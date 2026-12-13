import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';
import 'live_grid_page.dart';
import 'recorder_detail_page.dart';
import 'ui.dart';

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.api});
  final CctvApi api;
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  late final store = DeviceStore(widget.api)..load();
  String search = '';
  String statusFilter = 'all'; // all | online | issue
  bool checking = false;

  @override
  void dispose() {
    store.dispose();
    super.dispose();
  }

  Future<void> _runHealthCheck() async {
    setState(() => checking = true);
    try {
      await widget.api.checkNow();
      await store.load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Pemeriksaan perangkat selesai')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => checking = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const HubBrand(),
      actions: [
        IconButton(
          tooltip: 'Periksa status sekarang',
          onPressed: checking ? null : _runHealthCheck,
          icon: checking
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : const Icon(Icons.radar_rounded),
        ),
        IconButton(
          tooltip: 'Muat ulang',
          onPressed: store.load,
          icon: const Icon(Icons.refresh_rounded),
        ),
      ],
    ),
    body: AnimatedBuilder(
      animation: store,
      builder: (context, _) {
        final total = store.items.length;
        final onlineCount =
            store.items.where((d) => d['status'] == 'online').length;
        final issueCount = store.items
            .where(
              (d) => d['status'] == 'offline' || d['status'] == 'auth_error',
            )
            .length;
        final channelTotal = store.items.fold<int>(
          0,
          (sum, d) => sum + ((d['channel_count'] as num?)?.toInt() ?? 0),
        );

        final filtered = store.items.where((d) {
          final st = '${d['status'] ?? 'pending'}';
          if (statusFilter == 'online' && st != 'online') return false;
          if (statusFilter == 'issue' && st == 'online') return false;
          if (search.trim().isNotEmpty) {
            final q = search.toLowerCase();
            final hay =
                '${d['name'] ?? ''} ${d['host'] ?? ''} ${d['brand'] ?? ''} ${d['model'] ?? ''}'
                    .toLowerCase();
            if (!hay.contains(q)) return false;
          }
          return true;
        }).toList();

        return RefreshIndicator(
          onRefresh: store.load,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
            children: [
              Row(
                children: [
                  _KpiBox(
                    label: 'Perangkat',
                    value: '$total',
                    color: accent,
                  ),
                  const SizedBox(width: 8),
                  _KpiBox(
                    label: 'Online',
                    value: '$onlineCount',
                    color: onlineGreen,
                  ),
                  const SizedBox(width: 8),
                  _KpiBox(
                    label: 'Gangguan',
                    value: '$issueCount',
                    color: issueCount > 0 ? alertRed : Colors.white54,
                  ),
                  const SizedBox(width: 8),
                  _KpiBox(
                    label: 'Channel',
                    value: '$channelTotal',
                    color: Colors.white,
                  ),
                ],
              ),
              const SizedBox(height: 14),
              TextField(
                onChanged: (v) => setState(() => search = v),
                decoration: const InputDecoration(
                  prefixIcon: Icon(Icons.search_rounded),
                  hintText: 'Cari nama DVR/NVR, IP, atau brand...',
                ),
              ),
              const SizedBox(height: 10),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    ChoiceChip(
                      label: Text('Semua ($total)'),
                      selected: statusFilter == 'all',
                      onSelected: (_) => setState(() => statusFilter = 'all'),
                    ),
                    const SizedBox(width: 8),
                    ChoiceChip(
                      label: Text('Online ($onlineCount)'),
                      selected: statusFilter == 'online',
                      onSelected: (_) =>
                          setState(() => statusFilter = 'online'),
                    ),
                    const SizedBox(width: 8),
                    ChoiceChip(
                      label: Text('Bermasalah ($issueCount)'),
                      selected: statusFilter == 'issue',
                      onSelected: (_) => setState(() => statusFilter = 'issue'),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              if (store.loading && store.items.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(42),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (store.error != null && store.items.isEmpty)
                EmptyStateCard(
                  icon: Icons.cloud_off_rounded,
                  title: 'Koneksi ke server gagal',
                  subtitle: store.error!,
                  actionLabel: 'Muat ulang',
                  onAction: store.load,
                )
              else if (filtered.isEmpty)
                EmptyStateCard(
                  icon: Icons.dns_outlined,
                  title: 'Tidak ada perangkat',
                  subtitle: store.items.isEmpty
                      ? 'Belum ada DVR/NVR yang dapat diakses oleh akun Anda.'
                      : 'Tidak ada perangkat yang sesuai filter.',
                  actionLabel: statusFilter != 'all' || search.isNotEmpty
                      ? 'Reset filter'
                      : null,
                  onAction: () => setState(() {
                    statusFilter = 'all';
                    search = '';
                  }),
                )
              else
                ...filtered.map((d) => _DeviceCard(api: widget.api, device: d)),
            ],
          ),
        );
      },
    ),
  );
}

class _KpiBox extends StatelessWidget {
  const _KpiBox({
    required this.label,
    required this.value,
    required this.color,
  });
  final String label;
  final String value;
  final Color color;

  @override
  Widget build(BuildContext context) => Expanded(
    child: Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
      decoration: BoxDecoration(
        color: panel,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: panelBorder),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            value,
            style: TextStyle(
              fontSize: 19,
              fontWeight: FontWeight.w900,
              color: color,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 11, color: Colors.white54),
          ),
        ],
      ),
    ),
  );
}

class _DeviceCard extends StatelessWidget {
  const _DeviceCard({required this.api, required this.device});
  final CctvApi api;
  final Map<String, dynamic> device;

  @override
  Widget build(BuildContext context) {
    final status = '${device['status'] ?? 'pending'}';
    final statusColor = deviceStatusColor(status);
    final chCount = (device['channel_count'] as num?)?.toInt() ?? 0;
    final lastError = device['last_error'] as String?;

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        child: InkWell(
          borderRadius: BorderRadius.circular(18),
          onTap: () => Navigator.push(
            context,
            MaterialPageRoute(
              builder: (_) => RecorderDetailPage(api: api, device: device),
            ),
          ),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        color: statusColor.withValues(alpha: .14),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Icon(Icons.dns_rounded, color: statusColor),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${device['name'] ?? 'Perangkat'}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            '${device['host'] ?? '-'}:${device['port'] ?? '-'} • ${(device['protocol'] ?? 'auto').toString().toUpperCase()}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 12,
                              color: Colors.white54,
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
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  children: [
                    _MetaTag(
                      icon: Icons.videocam_outlined,
                      label: '$chCount Channel',
                    ),
                    if ((device['brand'] ?? '').toString().isNotEmpty)
                      _MetaTag(
                        icon: Icons.memory_rounded,
                        label: '${device['brand']} ${device['model'] ?? ''}'.trim(),
                      ),
                    _MetaTag(
                      icon: Icons.schedule_rounded,
                      label: 'Seen ${formatShortDateTime(device['last_seen_at'])}',
                    ),
                  ],
                ),
                if (lastError != null && lastError.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 8,
                    ),
                    decoration: BoxDecoration(
                      color: alertRed.withValues(alpha: .1),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      lastError,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12,
                        color: Colors.redAccent,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: () => Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) =>
                                RecorderDetailPage(api: api, device: device),
                          ),
                        ),
                        icon: const Icon(Icons.list_alt_rounded, size: 18),
                        label: const Text('Channel'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: () => Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => LiveGridPage(
                              api: api,
                              initialDeviceId: '${device['id']}',
                            ),
                          ),
                        ),
                        icon: const Icon(Icons.grid_view_rounded, size: 18),
                        label: const Text('Live Grid'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _MetaTag extends StatelessWidget {
  const _MetaTag({required this.icon, required this.label});
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
    decoration: BoxDecoration(
      color: surface,
      borderRadius: BorderRadius.circular(10),
      border: Border.all(color: panelBorder),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 13, color: Colors.white54),
        const SizedBox(width: 5),
        Text(
          label,
          style: const TextStyle(fontSize: 11, color: Colors.white70),
        ),
      ],
    ),
  );
}
