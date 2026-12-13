import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';
import 'hls_player_page.dart';

class PlaybackPage extends StatefulWidget {
  const PlaybackPage({super.key, required this.api, required this.channel});
  final CctvApi api;
  final Map<String, dynamic> channel;
  @override
  State<PlaybackPage> createState() => _PlaybackPageState();
}

class _PlaybackPageState extends State<PlaybackPage> {
  bool loading = false;
  String? error;
  Future<void> start() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final end = DateTime.now();
      final result = await widget.api.startPlayback(
        '${widget.channel['id']}',
        end.subtract(const Duration(hours: 1)),
        end,
      );
      if (!mounted) return;
      final url = result['hls_url'] as String?;
      if (url == null) throw Exception('HLS playback URL missing');
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(
          builder: (_) => HlsPlayerPage(
            api: widget.api,
            title: 'Playback ${widget.channel['name'] ?? ''}',
            url: url,
            fullscreen: true,
          ),
        ),
      );
    } catch (e) {
      if (mounted) {
        setState(() {
          error = '$e';
          loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text('Playback ${widget.channel['name'] ?? ''}')),
    body: Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('Playback 1 jam terakhir'),
            if (error != null)
              Text(error!, style: const TextStyle(color: Colors.redAccent)),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: loading ? null : start,
              icon: const Icon(Icons.play_arrow),
              label: Text(loading ? 'Memuat...' : 'Mulai playback'),
            ),
          ],
        ),
      ),
    ),
  );
}
