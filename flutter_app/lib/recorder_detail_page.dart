import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';
import 'hls_player_page.dart';
import 'live_grid_page.dart';
import 'playback_page.dart';
import 'ui.dart';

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
  List<Map<String, dynamic>> rows = [];
  bool loading = true;
  String? error;
  String search = '';
  int reloadSeed = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final list = await widget.api.deviceChannels('${widget.device['id']}');
      if (!mounted) return;
      setState(() {
        rows = list;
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

  @override
  Widget build(BuildContext context) {
    final status = '${widget.device['status'] ?? 'pending'}';
    final statusColor = deviceStatusColor(status);
    final filtered = rows.where((c) {
      if (search.trim().isEmpty) return true;
      final q = search.toLowerCase();
      return '${c['name'] ?? ''}'.toLowerCase().contains(q) ||
          '${c['channel_number'] ?? ''}'.contains(q);
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: Text('${widget.device['name'] ?? 'DVR / NVR'}'),
        actions: [
          IconButton(
            tooltip: 'Multi-View Live Grid',
            onPressed: () => Navigator.push(
              context,
              MaterialPageRoute(
                builder: (_) => LiveGridPage(
                  api: widget.api,
                  initialDeviceId: '${widget.device['id']}',
                ),
              ),
            ),
            icon: const Icon(Icons.grid_view_rounded),
          ),
          IconButton(
            tooltip: 'Muat ulang snapshot',
            onPressed: () {
              setState(() => reloadSeed++);
              _load();
            },
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          setState(() => reloadSeed++);
          await _load();
        },
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 28),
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
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                '${widget.device['host'] ?? '-'}:${widget.device['port'] ?? '-'}',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                  fontSize: 15,
                                ),
                              ),
                              const SizedBox(height: 4),
                              Text(
                                '${(widget.device['protocol'] ?? 'auto').toString().toUpperCase()} • ${widget.device['brand'] ?? 'Generic'} ${widget.device['model'] ?? ''}',
                                style: const TextStyle(
                                  color: Colors.white54,
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                        ),
                        StatusPill(
                          label: deviceStatusLabel(status),
                          color: statusColor,
                        ),
                      ],
                    ),
                    if (widget.device['last_error'] != null &&
                        '${widget.device['last_error']}'.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: alertRed.withValues(alpha: .12),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: Text(
                          '${widget.device['last_error']}',
                          style: const TextStyle(
                            color: Colors.redAccent,
                            fontSize: 12,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              onChanged: (v) => setState(() => search = v),
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search_rounded),
                hintText: 'Cari channel kamera...',
              ),
            ),
            const SizedBox(height: 14),
            if (loading)
              const Padding(
                padding: EdgeInsets.all(32),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (error != null)
              EmptyStateCard(
                icon: Icons.error_outline_rounded,
                title: 'Gagal memuat channel',
                subtitle: error!,
                actionLabel: 'Coba lagi',
                onAction: _load,
              )
            else if (filtered.isEmpty)
              const EmptyStateCard(
                icon: Icons.videocam_off_rounded,
                title: 'Tidak ada channel',
                subtitle: 'Tidak ada channel yang cocok atau diizinkan.',
              )
            else
              GridView.builder(
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: 2,
                  crossAxisSpacing: 12,
                  mainAxisSpacing: 12,
                  childAspectRatio: 0.96,
                ),
                itemCount: filtered.length,
                itemBuilder: (context, i) {
                  final c = filtered[i];
                  final chOnline = c['status'] == 'online';
                  final chNum = (c['channel_number'] as num?)?.toInt() ?? (i + 1);
                  final hasPtz = c['ptz_supported'] == true;
                  return Card(
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () => Navigator.push(
                        context,
                        MaterialPageRoute(
                          builder: (_) => HlsPlayerPage(
                            api: widget.api,
                            title:
                                '${widget.device['name'] ?? ''} • ${c['name'] ?? 'Channel'}',
                            channelId: '${c['id']}',
                            deviceId: '${widget.device['id']}',
                            channelNumber: chNum,
                            ptzSupported: hasPtz,
                          ),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            child: Stack(
                              fit: StackFit.expand,
                              children: [
                                ChannelSnapshotThumb(
                                  api: widget.api,
                                  deviceId: '${widget.device['id']}',
                                  channelNumber: chNum,
                                  reloadSeed: reloadSeed,
                                ),
                                Positioned(
                                  left: 8,
                                  top: 8,
                                  child: StatusPill(
                                    label: 'CH $chNum',
                                    color: chOnline ? onlineGreen : Colors.white54,
                                  ),
                                ),
                                if (hasPtz)
                                  const Positioned(
                                    right: 8,
                                    top: 8,
                                    child: StatusPill(label: 'PTZ', color: accent),
                                  ),
                                const Center(
                                  child: Icon(
                                    Icons.play_circle_fill_rounded,
                                    size: 38,
                                    color: Colors.white70,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.fromLTRB(10, 8, 8, 8),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        '${c['name'] ?? 'Channel $chNum'}',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w800,
                                          fontSize: 13,
                                        ),
                                      ),
                                      Text(
                                        '${c['codec'] ?? '-'} • ${c['resolution'] ?? '-'}',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          color: Colors.white54,
                                          fontSize: 11,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                IconButton(
                                  tooltip: 'Playback',
                                  visualDensity: VisualDensity.compact,
                                  icon: const Icon(
                                    Icons.history_rounded,
                                    size: 20,
                                    color: accent,
                                  ),
                                  onPressed: () => Navigator.push(
                                    context,
                                    MaterialPageRoute(
                                      builder: (_) => PlaybackPage(
                                        api: widget.api,
                                        channel: c,
                                      ),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
          ],
        ),
      ),
    );
  }
}
