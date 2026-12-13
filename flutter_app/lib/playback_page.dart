import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';
import 'hls_player_page.dart';
import 'ui.dart';

class PlaybackPage extends StatefulWidget {
  const PlaybackPage({super.key, required this.api, required this.channel});
  final CctvApi api;
  final Map<String, dynamic> channel;
  @override
  State<PlaybackPage> createState() => _PlaybackPageState();
}

class _PlaybackPageState extends State<PlaybackPage> {
  DateTime selectedDate = DateTime.now();
  double speed = 1.0;
  bool searching = false;
  bool starting = false;
  String? error;
  String? protocolUsed;
  List<Map<String, dynamic>> segments = [];
  double? _scrubSec;

  @override
  void initState() {
    super.initState();
    _searchDay();
  }

  Future<void> _pickDate() async {
    final picked = await showDatePicker(
      context: context,
      initialDate: selectedDate,
      firstDate: DateTime.now().subtract(const Duration(days: 90)),
      lastDate: DateTime.now(),
    );
    if (picked != null && mounted) {
      setState(() => selectedDate = picked);
      await _searchDay();
    }
  }

  Future<void> _searchDay() async {
    setState(() {
      searching = true;
      error = null;
    });
    try {
      final from = DateTime(
        selectedDate.year,
        selectedDate.month,
        selectedDate.day,
        0,
        0,
        0,
      );
      final to = DateTime(
        selectedDate.year,
        selectedDate.month,
        selectedDate.day,
        23,
        59,
        59,
      );
      final res = await widget.api.searchPlayback(
        '${widget.channel['id']}',
        from,
        to,
      );
      final rawSegments = (res['segments'] as List?) ?? [];
      if (!mounted) return;
      final parsed = rawSegments
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
      double? initialScrub;
      if (parsed.isNotEmpty) {
        final firstStart = DateTime.tryParse('${parsed.first['start_time']}');
        if (firstStart != null) {
          initialScrub = _secOfDay(firstStart.toLocal());
        }
      }
      setState(() {
        protocolUsed = '${res['protocol'] ?? ''}';
        segments = parsed;
        _scrubSec = initialScrub;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        error = e.toString().replaceFirst('Exception: ', '');
        segments = [];
      });
    } finally {
      if (mounted) setState(() => searching = false);
    }
  }

  Future<void> _playRange(DateTime from, DateTime to) async {
    setState(() {
      starting = true;
      error = null;
    });
    try {
      final result = await widget.api.startPlayback(
        '${widget.channel['id']}',
        from,
        to,
        speed: speed,
      );
      if (!mounted) return;
      final url = result['hls_url'] as String?;
      if (url == null || url.isEmpty) {
        throw Exception('URL playback HLS tidak tersedia');
      }
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => HlsPlayerPage(
            api: widget.api,
            title: 'Playback ${widget.channel['name'] ?? ''}',
            url: url,
            channelId: '${widget.channel['id']}',
            isPlayback: true,
            playbackStart: from,
            playbackEnd: to,
          ),
        ),
      );
    } catch (e) {
      if (mounted) {
        setState(() => error = e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => starting = false);
    }
  }

  String _dateLabel(DateTime d) {
    String two(int v) => v.toString().padLeft(2, '0');
    return '${two(d.day)}/${two(d.month)}/${d.year}';
  }

  String _timeLabel(dynamic raw) {
    final dt = DateTime.tryParse('$raw')?.toLocal();
    if (dt == null) return '-';
    String two(int v) => v.toString().padLeft(2, '0');
    return '${two(dt.hour)}:${two(dt.minute)}:${two(dt.second)}';
  }

  String _durLabel(int secs) {
    final h = secs ~/ 3600;
    final m = (secs % 3600) ~/ 60;
    final s = secs % 60;
    if (h > 0) return '${h}j ${m}m';
    if (m > 0) return '${m}m ${s}d';
    return '${s}d';
  }

  DateTime get _dayStart =>
      DateTime(selectedDate.year, selectedDate.month, selectedDate.day);

  double _secOfDay(DateTime localDt) {
    final diff = localDt.difference(_dayStart).inMilliseconds / 1000.0;
    return diff.clamp(0.0, 86400.0);
  }

  String _secLabel(double sec) {
    final total = sec.round().clamp(0, 86399);
    final h = total ~/ 3600;
    final m = (total % 3600) ~/ 60;
    final s = total % 60;
    String two(int v) => v.toString().padLeft(2, '0');
    return '${two(h)}:${two(m)}:${two(s)}';
  }

  Future<void> _playFromScrub() async {
    if (segments.isEmpty || starting) return;
    final targetSec = _scrubSec ?? 0.0;
    final targetDt = _dayStart.add(Duration(seconds: targetSec.round()));
    Map<String, dynamic>? containing;
    Map<String, dynamic>? upcoming;
    for (final seg in segments) {
      final s = DateTime.tryParse('${seg['start_time']}')?.toLocal();
      final e = DateTime.tryParse('${seg['end_time']}')?.toLocal();
      if (s == null || e == null) continue;
      if (!targetDt.isBefore(s) && targetDt.isBefore(e)) {
        containing = seg;
        break;
      }
      if (s.isAfter(targetDt) && upcoming == null) {
        upcoming = seg;
      }
    }
    if (containing != null) {
      final endDt = DateTime.parse('${containing['end_time']}');
      await _playRange(targetDt.toUtc(), endDt.toUtc());
    } else if (upcoming != null) {
      final startDt = DateTime.parse('${upcoming['start_time']}');
      final endDt = DateTime.parse('${upcoming['end_time']}');
      setState(() => _scrubSec = _secOfDay(startDt.toLocal()));
      await _playRange(startDt.toUtc(), endDt.toUtc());
    } else {
      final last = segments.last;
      final startDt = DateTime.parse('${last['start_time']}');
      final endDt = DateTime.parse('${last['end_time']}');
      setState(() => _scrubSec = _secOfDay(startDt.toLocal()));
      await _playRange(startDt.toUtc(), endDt.toUtc());
    }
  }

  Widget _buildTimeline24h() {
    final activeSec = _scrubSec ?? 0.0;
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text(
                  'Timeline 24 Jam (Geser / Ketuk)',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w800),
                ),
                Text(
                  _secLabel(activeSec),
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w800,
                    color: accent,
                    fontFeatures: [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            LayoutBuilder(
              builder: (context, constraints) {
                final w = constraints.maxWidth;
                void updateAt(double dx) {
                  final ratio = (dx / w).clamp(0.0, 1.0);
                  setState(() => _scrubSec = ratio * 86400.0);
                }

                return GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTapDown: (d) => updateAt(d.localPosition.dx),
                  onHorizontalDragStart: (d) => updateAt(d.localPosition.dx),
                  onHorizontalDragUpdate: (d) => updateAt(d.localPosition.dx),
                  child: Column(
                    children: [
                      SizedBox(
                        height: 44,
                        width: w,
                        child: Stack(
                          children: [
                            Positioned.fill(
                              top: 6,
                              bottom: 6,
                              child: Container(
                                decoration: BoxDecoration(
                                  color: const Color(0xFF0A111B),
                                  borderRadius: BorderRadius.circular(8),
                                  border: Border.all(color: panelBorder),
                                ),
                              ),
                            ),
                            ...segments.map((seg) {
                              final s = DateTime.tryParse('${seg['start_time']}')
                                  ?.toLocal();
                              final e = DateTime.tryParse('${seg['end_time']}')
                                  ?.toLocal();
                              if (s == null || e == null) {
                                return const SizedBox.shrink();
                              }
                              final startFrac = _secOfDay(s) / 86400.0;
                              final endFrac = _secOfDay(e) / 86400.0;
                              final left = startFrac * w;
                              final width = ((endFrac - startFrac) * w)
                                  .clamp(3.0, w - left);
                              return Positioned(
                                left: left,
                                top: 8,
                                bottom: 8,
                                width: width,
                                child: Container(
                                  decoration: BoxDecoration(
                                    color: accent.withValues(alpha: .78),
                                    borderRadius: BorderRadius.circular(3),
                                  ),
                                ),
                              );
                            }),
                            Positioned(
                              left: ((activeSec / 86400.0) * w - 1.5)
                                  .clamp(0.0, w - 3),
                              top: 0,
                              bottom: 0,
                              child: Container(
                                width: 3,
                                decoration: BoxDecoration(
                                  color: warnAmber,
                                  borderRadius: BorderRadius.circular(2),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 4),
                      const Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text('00:00',
                              style: TextStyle(fontSize: 10, color: Colors.white54)),
                          Text('06:00',
                              style: TextStyle(fontSize: 10, color: Colors.white54)),
                          Text('12:00',
                              style: TextStyle(fontSize: 10, color: Colors.white54)),
                          Text('18:00',
                              style: TextStyle(fontSize: 10, color: Colors.white54)),
                          Text('24:00',
                              style: TextStyle(fontSize: 10, color: Colors.white54)),
                        ],
                      ),
                    ],
                  ),
                );
              },
            ),
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: starting ? null : _playFromScrub,
                icon: const Icon(Icons.play_circle_outline_rounded, size: 18),
                label: Text(
                  starting
                      ? 'Membuka stream...'
                      : 'Putar dari ${_secLabel(activeSec)}',
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text('Playback • ${widget.channel['name'] ?? ''}')),
    body: ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: _pickDate,
                        icon: const Icon(Icons.calendar_today_rounded, size: 17),
                        label: Text(_dateLabel(selectedDate)),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: searching ? null : _searchDay,
                        icon: const Icon(Icons.search_rounded, size: 18),
                        label: Text(searching ? 'Mencari...' : 'Cari Rekaman'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                const Text(
                  'Kecepatan Playback',
                  style: TextStyle(fontSize: 12, color: Colors.white60),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  children: [0.5, 1.0, 2.0, 4.0, 8.0].map((s) {
                    return ChoiceChip(
                      label: Text('${s == 0.5 ? '0.5' : s.toInt()}x'),
                      selected: speed == s,
                      onSelected: (_) => setState(() => speed = s),
                    );
                  }).toList(),
                ),
                const SizedBox(height: 12),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                    onPressed: starting
                        ? null
                        : () {
                            final end = DateTime.now();
                            _playRange(
                              end.subtract(const Duration(hours: 1)),
                              end,
                            );
                          },
                    icon: const Icon(Icons.fast_rewind_rounded),
                    label: Text(
                      starting ? 'Membuka stream...' : 'Putar 1 Jam Terakhir',
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 16),
        if (error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Card(
              color: alertRed.withValues(alpha: .12),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Text(
                  error!,
                  style: const TextStyle(color: Colors.redAccent),
                ),
              ),
            ),
          ),
        const SizedBox(height: 12),
        if (!searching && segments.isNotEmpty) ...[
          _buildTimeline24h(),
          const SizedBox(height: 16),
        ],
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              'Segmen Rekaman (${segments.length})',
              style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
            ),
            if (protocolUsed != null && protocolUsed!.isNotEmpty)
              StatusPill(
                label: protocolUsed!.toUpperCase(),
                color: accent,
              ),
          ],
        ),
        const SizedBox(height: 10),
        if (searching)
          const Padding(
            padding: EdgeInsets.all(28),
            child: Center(child: CircularProgressIndicator()),
          )
        else if (segments.isEmpty)
          EmptyStateCard(
            icon: Icons.movie_filter_outlined,
            title: 'Tidak ada segmen ditemukan',
            subtitle:
                'Belum ada rekaman pada tanggal ${_dateLabel(selectedDate)} atau NVR tidak mengembalikan indeks rekaman.',
            actionLabel: 'Putar 1 Jam Terakhir',
            onAction: () {
              final end = DateTime.now();
              _playRange(end.subtract(const Duration(hours: 1)), end);
            },
          )
        else
          ...segments.map((seg) {
            final startDt = DateTime.tryParse('${seg['start_time']}');
            final endDt = DateTime.tryParse('${seg['end_time']}');
            final dur = (seg['duration_secs'] as num?)?.toInt() ?? 0;
            return Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Card(
                child: ListTile(
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 8,
                  ),
                  leading: Container(
                    width: 42,
                    height: 42,
                    decoration: BoxDecoration(
                      color: accent.withValues(alpha: .14),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(Icons.play_arrow_rounded, color: accent),
                  ),
                  title: Text(
                    '${_timeLabel(seg['start_time'])} — ${_timeLabel(seg['end_time'])}',
                    style: const TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 14,
                    ),
                  ),
                  subtitle: Text(
                    'Durasi ${_durLabel(dur)} • ${speed}x',
                    style: const TextStyle(color: Colors.white54, fontSize: 12),
                  ),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: (startDt == null || endDt == null || starting)
                      ? null
                      : () => _playRange(startDt, endDt),
                ),
              ),
            );
          }),
      ],
    ),
  );
}
