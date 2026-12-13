import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';
import 'api.dart';
import 'feature_api.dart';
import 'hls_player_page.dart';
import 'playback_page.dart';
import 'ui.dart';

class LiveGridPage extends StatefulWidget {
  const LiveGridPage({
    super.key,
    required this.api,
    this.initialDeviceId,
    this.embedded = false,
  });
  final CctvApi api;
  final String? initialDeviceId;
  final bool embedded;

  @override
  State<LiveGridPage> createState() => _LiveGridPageState();
}

class _LiveGridPageState extends State<LiveGridPage> {
  int gridSize = 4; // 1, 4, 9
  String quality = 'sub';
  String? deviceFilterId;
  List<Map<String, dynamic>> allChannels = [];
  List<String?> slots = List.filled(9, null);
  bool loading = true;
  String? error;

  @override
  void initState() {
    super.initState();
    deviceFilterId = widget.initialDeviceId;
    _loadChannels();
  }

  Future<void> _loadChannels() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final rows = await widget.api.channels();
      final filtered = deviceFilterId == null
          ? rows
          : rows.where((c) => '${c['device_id']}' == deviceFilterId).toList();
      final nextSlots = List<String?>.filled(9, null);
      for (var i = 0; i < 9 && i < filtered.length; i++) {
        nextSlots[i] = '${filtered[i]['id']}';
      }
      if (!mounted) return;
      setState(() {
        allChannels = rows;
        slots = nextSlots;
        loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        error = e.toString().replaceFirst('Exception: ', '');
        loading = false;
      });
    }
  }

  Map<String, dynamic>? _channelById(String? id) {
    if (id == null) return null;
    for (final c in allChannels) {
      if ('${c['id']}' == id) return c;
    }
    return null;
  }

  Future<void> _pickChannelForSlot(int index) async {
    final pool = deviceFilterId == null
        ? allChannels
        : allChannels
              .where((c) => '${c['device_id']}' == deviceFilterId)
              .toList();
    final chosen = await showModalBottomSheet<String?>(
      context: context,
      backgroundColor: surface,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 20),
          children: [
            const Text(
              'Pilih Kamera untuk Slot',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 12),
            ListTile(
              leading: const Icon(Icons.clear_rounded, color: Colors.white54),
              title: const Text('Kosongkan slot'),
              onTap: () => Navigator.pop(ctx, ''),
            ),
            ...pool.map((c) {
              final online = c['status'] == 'online';
              return ListTile(
                leading: Icon(
                  Icons.videocam_rounded,
                  color: online ? onlineGreen : Colors.white38,
                ),
                title: Text('${c['name'] ?? 'Channel'}'),
                subtitle: Text(
                  '${c['device_name'] ?? ''} • ${c['codec'] ?? '-'} • ${c['resolution'] ?? '-'}',
                ),
                trailing: slots[index] == '${c['id']}'
                    ? const Icon(Icons.check_circle, color: accent)
                    : null,
                onTap: () => Navigator.pop(ctx, '${c['id']}'),
              );
            }),
          ],
        ),
      ),
    );
    if (chosen == null || !mounted) return;
    setState(() {
      slots[index] = chosen.isEmpty ? null : chosen;
    });
  }

  @override
  Widget build(BuildContext context) {
    final crossAxis = gridSize == 1 ? 1 : (gridSize == 4 ? 2 : 3);
    final body = Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
          child: Row(
            children: [
              SegmentedButton<int>(
                segments: const [
                  ButtonSegment(value: 1, label: Text('1x1')),
                  ButtonSegment(value: 4, label: Text('2x2')),
                  ButtonSegment(value: 9, label: Text('3x3')),
                ],
                selected: {gridSize},
                onSelectionChanged: (v) => setState(() => gridSize = v.first),
                showSelectedIcon: false,
                style: ButtonStyle(
                  visualDensity: VisualDensity.compact,
                  backgroundColor: WidgetStateProperty.resolveWith(
                    (s) => s.contains(WidgetState.selected)
                        ? accent.withValues(alpha: .2)
                        : surface,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              ChoiceChip(
                label: Text(quality == 'main' ? 'HD' : 'SD'),
                selected: quality == 'main',
                onSelected: (v) => setState(() => quality = v ? 'main' : 'sub'),
              ),
              const Spacer(),
              IconButton(
                tooltip: 'Muat ulang channel',
                onPressed: _loadChannels,
                icon: const Icon(Icons.refresh_rounded),
              ),
            ],
          ),
        ),
        Expanded(
          child: loading
              ? const Center(child: CircularProgressIndicator())
              : error != null
              ? Padding(
                  padding: const EdgeInsets.all(18),
                  child: EmptyStateCard(
                    icon: Icons.error_outline_rounded,
                    title: 'Gagal memuat kamera',
                    subtitle: error!,
                    actionLabel: 'Coba lagi',
                    onAction: _loadChannels,
                  ),
                )
              : allChannels.isEmpty
              ? const Padding(
                  padding: EdgeInsets.all(18),
                  child: EmptyStateCard(
                    icon: Icons.videocam_off_rounded,
                    title: 'Belum ada kamera tersedia',
                    subtitle:
                        'Pastikan perangkat online atau hubungi admin untuk izin channel.',
                  ),
                )
              : GridView.builder(
                  padding: const EdgeInsets.fromLTRB(12, 0, 12, 16),
                  gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: crossAxis,
                    crossAxisSpacing: 8,
                    mainAxisSpacing: 8,
                    childAspectRatio: gridSize == 1 ? 16 / 10 : 1.18,
                  ),
                  itemCount: gridSize,
                  itemBuilder: (context, idx) {
                    final ch = _channelById(slots[idx]);
                    if (ch == null) {
                      return InkWell(
                        borderRadius: BorderRadius.circular(14),
                        onTap: () => _pickChannelForSlot(idx),
                        child: Container(
                          decoration: BoxDecoration(
                            color: surface,
                            borderRadius: BorderRadius.circular(14),
                            border: Border.all(color: panelBorder),
                          ),
                          child: const Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              Icon(Icons.add_circle_outline, color: Colors.white38),
                              SizedBox(height: 6),
                              Text(
                                'Pilih kamera',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: Colors.white54,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                    }
                    return _LiveGridTile(
                      key: ValueKey('${ch['id']}_$quality'),
                      api: widget.api,
                      channel: ch,
                      quality: quality,
                      slotIndex: idx,
                      compact: gridSize == 9,
                      onPick: () => _pickChannelForSlot(idx),
                      onOpenFullscreen: () => Navigator.push(
                        context,
                        MaterialPageRoute(
                          builder: (_) => HlsPlayerPage(
                            api: widget.api,
                            title:
                                '${ch['device_name'] ?? ''} • ${ch['name'] ?? ''}',
                            channelId: '${ch['id']}',
                            deviceId: '${ch['device_id']}',
                            channelNumber: ch['channel_number'] as int?,
                            ptzSupported: ch['ptz_supported'] == true,
                            initialQuality: quality,
                          ),
                        ),
                      ),
                      onOpenPlayback: () => Navigator.push(
                        context,
                        MaterialPageRoute(
                          builder: (_) =>
                              PlaybackPage(api: widget.api, channel: ch),
                        ),
                      ),
                    );
                  },
                ),
        ),
      ],
    );

    if (widget.embedded) return body;
    return Scaffold(
      appBar: AppBar(title: const Text('Live Grid')),
      body: body,
    );
  }
}

class _LiveGridTile extends StatefulWidget {
  const _LiveGridTile({
    super.key,
    required this.api,
    required this.channel,
    required this.quality,
    required this.slotIndex,
    required this.compact,
    required this.onPick,
    required this.onOpenFullscreen,
    required this.onOpenPlayback,
  });
  final CctvApi api;
  final Map<String, dynamic> channel;
  final String quality;
  final int slotIndex;
  final bool compact;
  final VoidCallback onPick;
  final VoidCallback onOpenFullscreen;
  final VoidCallback onOpenPlayback;

  @override
  State<_LiveGridTile> createState() => _LiveGridTileState();
}

class _LiveGridTileState extends State<_LiveGridTile> {
  VideoPlayerController? _controller;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _start(delayMs: widget.slotIndex * 180);
  }

  Future<void> _start({int delayMs = 0}) async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      if (delayMs > 0) {
        await Future.delayed(Duration(milliseconds: delayMs));
        if (!mounted) return;
      }
      final stream = await widget.api.startStream(
        '${widget.channel['id']}',
        quality: widget.quality,
      );
      final hlsPath = stream['hls_url'] as String?;
      if (hlsPath == null || hlsPath.isEmpty) {
        throw Exception('URL stream kosong');
      }
      final raw = Uri.parse(hlsPath);
      final resolved = raw.hasScheme
          ? raw
          : Uri.parse('${widget.api.baseUrl}$hlsPath');
      await widget.api.waitForHlsReady(resolved);
      if (!mounted) return;
      late VideoPlayerController ctrl;
      for (var attempt = 0; attempt < 2; attempt++) {
        ctrl = VideoPlayerController.networkUrl(
          resolved,
          formatHint: VideoFormat.hls,
          httpHeaders: {
            if (widget.api.accessToken != null)
              'Authorization': 'Bearer ${widget.api.accessToken}',
          },
        );
        try {
          await ctrl.initialize();
          break;
        } catch (_) {
          await ctrl.dispose();
          if (attempt == 1 || !mounted) rethrow;
          await Future.delayed(const Duration(milliseconds: 800));
        }
      }
      await ctrl.setVolume(0);
      await ctrl.play();
      if (!mounted) {
        ctrl.dispose();
        return;
      }
      _controller?.dispose();
      setState(() {
        _controller = ctrl;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final online = widget.channel['status'] == 'online';
    return ClipRRect(
      borderRadius: BorderRadius.circular(14),
      child: Container(
        decoration: BoxDecoration(
          color: const Color(0xFF0A111B),
          border: Border.all(color: panelBorder),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (_controller != null && _controller!.value.isInitialized)
              FittedBox(
                fit: BoxFit.cover,
                child: SizedBox(
                  width: _controller!.value.size.width,
                  height: _controller!.value.size.height,
                  child: VideoPlayer(_controller!),
                ),
              )
            else if (_loading)
              const Center(child: CircularProgressIndicator(strokeWidth: 2))
            else
              InkWell(
                onTap: _start,
                child: Center(
                  child: Padding(
                    padding: const EdgeInsets.all(8),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.refresh_rounded, color: Colors.white54),
                        const SizedBox(height: 4),
                        Text(
                          _error ?? 'Stream gagal',
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontSize: 10,
                            color: Colors.white54,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            Positioned.fill(
              child: Material(
                color: Colors.transparent,
                child: InkWell(onTap: widget.onOpenFullscreen),
              ),
            ),
            Positioned(
              left: 0,
              right: 0,
              top: 0,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                decoration: const BoxDecoration(
                  gradient: LinearGradient(
                    colors: [Colors.black87, Colors.transparent],
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                  ),
                ),
                child: Row(
                  children: [
                    Container(
                      width: 7,
                      height: 7,
                      decoration: BoxDecoration(
                        color: online ? onlineGreen : alertRed,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 5),
                    Expanded(
                      child: Text(
                        '${widget.channel['name'] ?? 'Cam'}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: widget.compact ? 10 : 11,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                    if (!widget.compact)
                      InkWell(
                        onTap: widget.onPick,
                        child: const Icon(
                          Icons.swap_horiz_rounded,
                          size: 16,
                          color: Colors.white70,
                        ),
                      ),
                  ],
                ),
              ),
            ),
            if (!widget.compact)
              Positioned(
                right: 6,
                bottom: 6,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _miniBtn(Icons.history_rounded, widget.onOpenPlayback),
                    const SizedBox(width: 4),
                    _miniBtn(Icons.fullscreen_rounded, widget.onOpenFullscreen),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _miniBtn(IconData icon, VoidCallback onTap) => InkWell(
    onTap: onTap,
    borderRadius: BorderRadius.circular(8),
    child: Container(
      padding: const EdgeInsets.all(5),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: .65),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Icon(icon, size: 15, color: Colors.white),
    ),
  );
}
