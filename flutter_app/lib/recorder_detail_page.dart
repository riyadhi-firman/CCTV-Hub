import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';
import 'hls_player_page.dart';
import 'playback_page.dart';

class RecorderDetailPage extends StatefulWidget {
  const RecorderDetailPage({
    super.key,
    required this.api,
    required this.device,
  });
  final CctvApi api;
  final Map<String, dynamic> device;
  @override
  State<RecorderDetailPage> createState() => _RecorderDetailPageState();
}

class _RecorderDetailPageState extends State<RecorderDetailPage> {
  late Future<List<Map<String, dynamic>>> future;
  @override
  void initState() {
    super.initState();
    future = widget.api.channels();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text('${widget.device['name'] ?? 'DVR / NVR'} channels'),
    ),
    body: FutureBuilder<List<Map<String, dynamic>>>(
      future: future,
      builder: (context, snap) {
        if (!snap.hasData) {
          return const Center(child: CircularProgressIndicator());
        }
        final rows = snap.data!
            .where((c) => '${c['device_id']}' == '${widget.device['id']}')
            .toList();
        return GridView.builder(
          padding: const EdgeInsets.all(16),
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 2,
            crossAxisSpacing: 12,
            mainAxisSpacing: 12,
            childAspectRatio: 1.25,
          ),
          itemCount: rows.length,
          itemBuilder: (context, i) {
            final c = rows[i];
            return Card(
              child: InkWell(
                onTap: () async {
                  final s = await widget.api.startStream('${c['id']}');
                  final u = s['hls_url'] as String?;
                  if (u != null && context.mounted) {
                    Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) => HlsPlayerPage(
                          api: widget.api,
                          title: '${c['name'] ?? 'Channel'}',
                          url: u,
                        ),
                      ),
                    );
                  }
                },
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Container(
                          decoration: BoxDecoration(
                            color: Colors.black26,
                            borderRadius: BorderRadius.circular(14),
                          ),
                          child: const Center(
                            child: Icon(
                              Icons.play_circle_fill_rounded,
                              size: 44,
                              color: Colors.white70,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      Text(
                        '${c['name'] ?? 'Channel ${i + 1}'}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontWeight: FontWeight.w800),
                      ),
                      Text(
                        '${c['status'] ?? 'unknown'}',
                        style: const TextStyle(color: Colors.white54),
                      ),
                      Align(
                        alignment: Alignment.centerRight,
                        child: IconButton(
                          tooltip: 'Playback',
                          icon: const Icon(Icons.history),
                          onPressed: () => Navigator.push(
                            context,
                            MaterialPageRoute(
                              builder: (_) =>
                                  PlaybackPage(api: widget.api, channel: c),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        );
      },
    ),
  );
}
