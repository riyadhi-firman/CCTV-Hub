import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:video_player/video_player.dart';
import 'api.dart';
import 'feature_api.dart';
import 'ui.dart';

class HlsPlayerPage extends StatefulWidget {
  const HlsPlayerPage({
    super.key,
    required this.api,
    required this.title,
    this.url,
    this.channelId,
    this.deviceId,
    this.channelNumber,
    this.ptzSupported = false,
    this.initialQuality = 'main',
    this.isPlayback = false,
    this.fullscreen = false,
    this.playbackStart,
    this.playbackEnd,
  });
  final CctvApi api;
  final String title;
  final String? url;
  final String? channelId;
  final String? deviceId;
  final int? channelNumber;
  final bool ptzSupported;
  final String initialQuality;
  final bool isPlayback;
  final bool fullscreen;
  final DateTime? playbackStart;
  final DateTime? playbackEnd;

  @override
  State<HlsPlayerPage> createState() => _HlsPlayerPageState();
}

class _HlsPlayerPageState extends State<HlsPlayerPage> {
  VideoPlayerController? controller;
  bool loading = true;
  bool muted = false;
  bool isLandscape = false;
  String? error;
  late String quality;
  String? ptzStatus;

  @override
  void initState() {
    super.initState();
    quality = widget.initialQuality;
    isLandscape = widget.fullscreen;
    if (isLandscape) {
      _applyOrientation(true);
    }
    _initStream(overrideUrl: widget.url);
  }

  Future<void> _applyOrientation(bool landscape) async {
    if (landscape) {
      await SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
      await SystemChrome.setPreferredOrientations([
        DeviceOrientation.landscapeLeft,
        DeviceOrientation.landscapeRight,
      ]);
    } else {
      await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
      await SystemChrome.setPreferredOrientations([
        DeviceOrientation.portraitUp,
        DeviceOrientation.landscapeLeft,
        DeviceOrientation.landscapeRight,
      ]);
    }
  }

  Future<void> _initStream({String? overrideUrl}) async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      String? targetUrl = overrideUrl;
      if (targetUrl == null && widget.channelId != null && !widget.isPlayback) {
        final stream = await widget.api.startStream(
          widget.channelId!,
          quality: quality,
        );
        targetUrl = stream['hls_url'] as String?;
      }
      if (targetUrl == null || targetUrl.isEmpty) {
        throw Exception('URL video tidak tersedia');
      }
      final raw = Uri.parse(targetUrl);
      final resolved = raw.hasScheme
          ? raw
          : Uri.parse('${widget.api.baseUrl}$targetUrl');
      await widget.api.waitForHlsReady(resolved);
      if (!mounted) return;
      late VideoPlayerController next;
      for (var attempt = 0; attempt < 2; attempt++) {
        next = VideoPlayerController.networkUrl(
          resolved,
          formatHint: VideoFormat.hls,
          httpHeaders: {
            if (widget.api.accessToken != null)
              'Authorization': 'Bearer ${widget.api.accessToken}',
          },
        );
        try {
          await next.initialize();
          break;
        } catch (_) {
          await next.dispose();
          if (attempt == 1 || !mounted) rethrow;
          await Future.delayed(const Duration(milliseconds: 800));
        }
      }
      await next.setVolume(muted ? 0 : 1);
      await next.play();
      if (!mounted) {
        next.dispose();
        return;
      }
      final old = controller;
      setState(() {
        controller = next;
        loading = false;
      });
      old?.dispose();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        error = e.toString().replaceFirst('Exception: ', '');
        loading = false;
      });
    }
  }

  Future<void> _sendPtz(String command) async {
    if (widget.channelId == null) return;
    setState(() => ptzStatus = 'PTZ: $command');
    try {
      await widget.api.ptzControl(widget.channelId!, command);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => ptzStatus = null);
    }
  }

  Future<void> _showSnapshot() async {
    if (widget.deviceId == null || widget.channelNumber == null) return;
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: panel,
        title: Text('Snapshot • ${widget.title}'),
        content: AspectRatio(
          aspectRatio: 16 / 9,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: ChannelSnapshotThumb(
              api: widget.api,
              deviceId: widget.deviceId!,
              channelNumber: widget.channelNumber!,
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Tutup'),
          ),
        ],
      ),
    );
  }

  @override
  void dispose() {
    controller?.dispose();
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
    super.dispose();
  }

  String _fmtDur(Duration d) {
    final total = d.inSeconds.clamp(0, 864000);
    final h = total ~/ 3600;
    final m = (total % 3600) ~/ 60;
    final s = total % 60;
    String two(int v) => v.toString().padLeft(2, '0');
    return h > 0 ? '${two(h)}:${two(m)}:${two(s)}' : '${two(m)}:${two(s)}';
  }

  String _fmtClock(DateTime dt) {
    final local = dt.toLocal();
    String two(int v) => v.toString().padLeft(2, '0');
    return '${two(local.hour)}:${two(local.minute)}:${two(local.second)}';
  }

  Widget _buildControlBar(VideoPlayerController? ctrl, bool initialized) {
    Widget buildContent(VideoPlayerValue? val) {
      final pos = val?.position ?? Duration.zero;
      final mediaDur = val?.duration ?? Duration.zero;
      final expectedDur = (widget.playbackStart != null && widget.playbackEnd != null)
          ? widget.playbackEnd!.difference(widget.playbackStart!)
          : Duration.zero;
      final effectiveDur = mediaDur > Duration.zero ? mediaDur : expectedDur;
      final maxMs = effectiveDur.inMilliseconds > 0
          ? effectiveDur.inMilliseconds.toDouble()
          : 1.0;
      final posMs = pos.inMilliseconds.clamp(0, maxMs.toInt()).toDouble();

      final leftLabel = widget.playbackStart != null
          ? _fmtClock(widget.playbackStart!.add(pos))
          : _fmtDur(pos);
      final rightLabel = widget.playbackEnd != null
          ? _fmtClock(widget.playbackEnd!)
          : _fmtDur(effectiveDur);

      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: .72),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (widget.isPlayback && initialized) ...[
              Row(
                children: [
                  Text(
                    leftLabel,
                    style: const TextStyle(
                      fontSize: 11,
                      color: Colors.white70,
                      fontFeatures: [FontFeature.tabularFigures()],
                    ),
                  ),
                  Expanded(
                    child: SliderTheme(
                      data: SliderTheme.of(context).copyWith(
                        trackHeight: 3,
                        thumbShape: const RoundSliderThumbShape(
                          enabledThumbRadius: 6,
                        ),
                        overlayShape: const RoundSliderOverlayShape(
                          overlayRadius: 12,
                        ),
                        activeTrackColor: accent,
                        inactiveTrackColor: Colors.white24,
                        thumbColor: Colors.white,
                      ),
                      child: Slider(
                        value: posMs,
                        min: 0,
                        max: maxMs,
                        onChanged: effectiveDur > Duration.zero
                            ? (v) => ctrl?.seekTo(
                                Duration(milliseconds: v.round()),
                              )
                            : null,
                      ),
                    ),
                  ),
                  Text(
                    rightLabel,
                    style: const TextStyle(
                      fontSize: 11,
                      color: Colors.white70,
                      fontFeatures: [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              ),
            ],
            Row(
              children: [
                IconButton(
                  onPressed: !initialized || ctrl == null
                      ? null
                      : () async {
                          if (ctrl.value.isPlaying) {
                            await ctrl.pause();
                          } else {
                            await ctrl.play();
                          }
                          if (mounted) setState(() {});
                        },
                  icon: Icon(
                    initialized && (val?.isPlaying ?? false)
                        ? Icons.pause_rounded
                        : Icons.play_arrow_rounded,
                  ),
                ),
                if (widget.isPlayback) ...[
                  IconButton(
                    tooltip: 'Mundur 10 detik',
                    onPressed: !initialized || ctrl == null
                        ? null
                        : () {
                            final next = pos - const Duration(seconds: 10);
                            ctrl.seekTo(
                              next < Duration.zero ? Duration.zero : next,
                            );
                          },
                    icon: const Icon(Icons.replay_10_rounded),
                  ),
                  IconButton(
                    tooltip: 'Maju 10 detik',
                    onPressed: !initialized || ctrl == null
                        ? null
                        : () {
                            final next = pos + const Duration(seconds: 10);
                            final capped = effectiveDur > Duration.zero &&
                                    next > effectiveDur
                                ? effectiveDur
                                : next;
                            ctrl.seekTo(capped);
                          },
                    icon: const Icon(Icons.forward_10_rounded),
                  ),
                ],
                IconButton(
                  onPressed: !initialized || ctrl == null
                      ? null
                      : () async {
                          muted = !muted;
                          await ctrl.setVolume(muted ? 0 : 1);
                          if (mounted) setState(() {});
                        },
                  icon: Icon(
                    muted ? Icons.volume_off_rounded : Icons.volume_up_rounded,
                  ),
                ),
                const Spacer(),
                IconButton(
                  tooltip: isLandscape ? 'Keluar fullscreen' : 'Fullscreen',
                  onPressed: () async {
                    final next = !isLandscape;
                    setState(() => isLandscape = next);
                    await _applyOrientation(next);
                  },
                  icon: Icon(
                    isLandscape
                        ? Icons.fullscreen_exit_rounded
                        : Icons.fullscreen_rounded,
                  ),
                ),
              ],
            ),
          ],
        ),
      );
    }

    if (ctrl == null || !initialized) return buildContent(null);
    return ValueListenableBuilder<VideoPlayerValue>(
      valueListenable: ctrl,
      builder: (_, val, _) => buildContent(val),
    );
  }

  @override
  Widget build(BuildContext context) {
    final ctrl = controller;
    final initialized = ctrl != null && ctrl.value.isInitialized;
    final showPtz =
        widget.ptzSupported && !widget.isPlayback && widget.api.canWrite;

    return Scaffold(
      backgroundColor: Colors.black,
      appBar: isLandscape
          ? null
          : AppBar(
              title: Text(widget.title),
              actions: [
                if (!widget.isPlayback && widget.channelId != null)
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: ChoiceChip(
                      label: Text(quality == 'main' ? 'HD' : 'SD'),
                      selected: quality == 'main',
                      onSelected: (hd) {
                        setState(() => quality = hd ? 'main' : 'sub');
                        _initStream();
                      },
                    ),
                  ),
                if (widget.deviceId != null && widget.channelNumber != null)
                  IconButton(
                    tooltip: 'Snapshot',
                    onPressed: _showSnapshot,
                    icon: const Icon(Icons.photo_camera_outlined),
                  ),
                IconButton(
                  tooltip: 'Muat ulang',
                  onPressed: () => _initStream(overrideUrl: widget.url),
                  icon: const Icon(Icons.refresh_rounded),
                ),
              ],
            ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: Stack(
                alignment: Alignment.center,
                children: [
                  if (initialized)
                    Center(
                      child: AspectRatio(
                        aspectRatio: ctrl.value.aspectRatio,
                        child: VideoPlayer(ctrl),
                      ),
                    )
                  else if (loading)
                    const Center(child: CircularProgressIndicator())
                  else
                    Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(
                              Icons.videocam_off_rounded,
                              size: 46,
                              color: Colors.white38,
                            ),
                            const SizedBox(height: 10),
                            Text(
                              error ??
                                  ctrl?.value.errorDescription ??
                                  'Gagal memutar video',
                              textAlign: TextAlign.center,
                              style: const TextStyle(color: Colors.white70),
                            ),
                            const SizedBox(height: 16),
                            SizedBox(
                              width: 160,
                              child: FilledButton.icon(
                                onPressed: () =>
                                    _initStream(overrideUrl: widget.url),
                                icon: const Icon(Icons.refresh_rounded),
                                label: const Text('Coba lagi'),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  Positioned(
                    left: 12,
                    top: 12,
                    child: StatusPill(
                      label: widget.isPlayback ? 'PLAYBACK' : 'LIVE ${quality.toUpperCase()}',
                      color: widget.isPlayback ? warnAmber : onlineGreen,
                    ),
                  ),
                  if (ptzStatus != null)
                    Positioned(
                      right: 12,
                      top: 12,
                      child: StatusPill(label: ptzStatus!, color: accent),
                    ),
                  Positioned(
                    left: 12,
                    right: 12,
                    bottom: 12,
                    child: _buildControlBar(ctrl, initialized),
                  ),
                ],
              ),
            ),
            if (!isLandscape && showPtz)
              Container(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                decoration: const BoxDecoration(
                  color: surface,
                  border: Border(top: BorderSide(color: panelBorder)),
                ),
                child: Column(
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text(
                          'Kontrol PTZ',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        TextButton.icon(
                          onPressed: () => _sendPtz('stop'),
                          icon: const Icon(Icons.stop_circle_outlined, size: 18),
                          label: const Text('Stop'),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                      children: [
                        _ptzBtn(Icons.arrow_back_rounded, 'Kiri', 'pan_left'),
                        _ptzBtn(Icons.arrow_upward_rounded, 'Atas', 'tilt_up'),
                        _ptzBtn(Icons.arrow_downward_rounded, 'Bawah', 'tilt_down'),
                        _ptzBtn(Icons.arrow_forward_rounded, 'Kanan', 'pan_right'),
                        _ptzBtn(Icons.zoom_in_rounded, 'Zoom+', 'zoom_in'),
                        _ptzBtn(Icons.zoom_out_rounded, 'Zoom-', 'zoom_out'),
                      ],
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _ptzBtn(IconData icon, String label, String cmd) => GestureDetector(
    onTapDown: (_) => _sendPtz(cmd),
    onTapUp: (_) => _sendPtz('stop'),
    onTapCancel: () => _sendPtz('stop'),
    child: Container(
      width: 50,
      padding: const EdgeInsets.symmetric(vertical: 8),
      decoration: BoxDecoration(
        color: panel,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: panelBorder),
      ),
      child: Column(
        children: [
          Icon(icon, size: 20, color: accent),
          const SizedBox(height: 2),
          Text(
            label,
            style: const TextStyle(fontSize: 10, color: Colors.white70),
          ),
        ],
      ),
    ),
  );
}
