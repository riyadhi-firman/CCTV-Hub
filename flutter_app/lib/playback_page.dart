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
      setState(() {
        protocolUsed = '${res['protocol'] ?? ''}';
        segments = rawSegments
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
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
