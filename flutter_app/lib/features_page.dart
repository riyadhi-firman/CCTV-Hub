import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';
import 'hls_player_page.dart';

class ChannelsPage extends StatefulWidget {
  const ChannelsPage({super.key, required this.api});
  final CctvApi api;
  @override
  State<ChannelsPage> createState() => _ChannelsPageState();
}

class _ChannelsPageState extends State<ChannelsPage> {
  List<Map<String, dynamic>> rows = [];
  String? error;
  bool busy = true;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      rows = await widget.api.channels();
    } catch (e) {
      error = e.toString();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Live View')),
      body: busy
          ? const Center(child: CircularProgressIndicator())
          : error != null
          ? Center(child: Text(error!))
          : RefreshIndicator(
              onRefresh: load,
              child: ListView.builder(
                padding: const EdgeInsets.all(18),
                itemCount: rows.length,
                itemBuilder: (context, i) {
                  final c = rows[i];
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Card(
                      child: ListTile(
                        contentPadding: const EdgeInsets.all(16),
                        leading: Icon(
                          Icons.videocam,
                          color: c['status'] == 'online'
                              ? Colors.green
                              : Colors.grey,
                        ),
                        title: Text(
                          '${c['device_name'] ?? ''} / ${c['name'] ?? 'Channel'}',
                        ),
                        subtitle: Text(
                          '${c['codec'] ?? '-'} • ${c['resolution'] ?? '-'} • ${c['status'] ?? '-'}',
                        ),
                        onTap: () async {
                          try {
                            final stream = await widget.api.startStream(
                              '${c['id']}',
                            );
                            final hlsUrl = stream['hls_url'] as String?;
                            if (!context.mounted ||
                                hlsUrl == null ||
                                hlsUrl.isEmpty)
                              throw Exception('HLS URL tidak tersedia');
                            await Navigator.push(
                              context,
                              MaterialPageRoute(
                                builder: (_) => HlsPlayerPage(
                                  api: widget.api,
                                  title:
                                      '${c['device_name'] ?? ''} / ${c['name'] ?? 'Channel'}',
                                  url: hlsUrl,
                                ),
                              ),
                            );
                          } catch (e) {
                            if (context.mounted)
                              ScaffoldMessenger.of(
                                context,
                              ).showSnackBar(SnackBar(content: Text('$e')));
                          }
                        },
                      ),
                    ),
                  );
                },
              ),
            ),
    );
  }
}
