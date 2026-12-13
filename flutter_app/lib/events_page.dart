import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';
import 'ui.dart';

class EventsPage extends StatefulWidget {
  const EventsPage({super.key, required this.api});
  final CctvApi api;
  @override
  State<EventsPage> createState() => _EventsPageState();
}

class _EventsPageState extends State<EventsPage> {
  List<Map<String, dynamic>> rows = [];
  bool loading = true;
  bool checking = false;
  String? error;
  bool? ackFilter; // null = all, false = unacked, true = acked

  @override
  void initState() {
    super.initState();
    reload();
  }

  Future<void> reload() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final data = await widget.api.events(acknowledged: ackFilter);
      if (!mounted) return;
      setState(() {
        rows = data;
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

  Future<void> _checkNow() async {
    setState(() => checking = true);
    try {
      await widget.api.checkNow();
      await reload();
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

  Future<void> _ack(String id) async {
    try {
      await widget.api.ackEvent(id);
      await reload();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Color _severityColor(String? sev) {
    switch (sev) {
      case 'critical':
      case 'error':
        return alertRed;
      case 'warning':
        return warnAmber;
      default:
        return accent;
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Event & Alarm'),
      actions: [
        IconButton(
          tooltip: 'Periksa status perangkat',
          onPressed: checking ? null : _checkNow,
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
          onPressed: reload,
          icon: const Icon(Icons.refresh_rounded),
        ),
      ],
    ),
    body: Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 6, 16, 10),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                ChoiceChip(
                  label: const Text('Semua'),
                  selected: ackFilter == null,
                  onSelected: (_) {
                    setState(() => ackFilter = null);
                    reload();
                  },
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  label: const Text('Belum Diakui'),
                  selected: ackFilter == false,
                  onSelected: (_) {
                    setState(() => ackFilter = false);
                    reload();
                  },
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  label: const Text('Sudah Diakui'),
                  selected: ackFilter == true,
                  onSelected: (_) {
                    setState(() => ackFilter = true);
                    reload();
                  },
                ),
              ],
            ),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: reload,
            child: loading
                ? const Center(child: CircularProgressIndicator())
                : error != null
                ? ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      EmptyStateCard(
                        icon: Icons.error_outline_rounded,
                        title: 'Gagal memuat event',
                        subtitle: error!,
                        actionLabel: 'Coba lagi',
                        onAction: reload,
                      ),
                    ],
                  )
                : rows.isEmpty
                ? ListView(
                    padding: const EdgeInsets.all(16),
                    children: const [
                      EmptyStateCard(
                        icon: Icons.notifications_none_rounded,
                        title: 'Belum ada alarm/event',
                        subtitle:
                            'Semua perangkat berada dalam kondisi normal.',
                      ),
                    ],
                  )
                : ListView.separated(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 28),
                    itemCount: rows.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (context, i) {
                      final e = rows[i];
                      final ack = e['acknowledged'] == true;
                      final sev = '${e['severity'] ?? 'info'}';
                      final sevColor = _severityColor(sev);
                      return Card(
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  StatusPill(
                                    label: sev.toUpperCase(),
                                    color: sevColor,
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      '${e['device_name'] ?? 'Sistem'}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w800,
                                        fontSize: 13,
                                      ),
                                    ),
                                  ),
                                  Text(
                                    formatShortDateTime(e['occurred_at']),
                                    style: const TextStyle(
                                      fontSize: 11,
                                      color: Colors.white54,
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 8),
                              Text(
                                '${e['message'] ?? e['event_type'] ?? 'Event'}',
                                style: const TextStyle(
                                  fontSize: 14,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 10),
                              Row(
                                mainAxisAlignment:
                                    MainAxisAlignment.spaceBetween,
                                children: [
                                  Text(
                                    'Tipe: ${e['event_type'] ?? '-'}',
                                    style: const TextStyle(
                                      fontSize: 11,
                                      color: Colors.white54,
                                    ),
                                  ),
                                  if (ack)
                                    const StatusPill(
                                      label: 'Diakui',
                                      color: onlineGreen,
                                    )
                                  else if (widget.api.canWrite)
                                    SizedBox(
                                      height: 34,
                                      child: FilledButton(
                                        onPressed: () => _ack('${e['id']}'),
                                        style: FilledButton.styleFrom(
                                          minimumSize: const Size(84, 34),
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 14,
                                          ),
                                        ),
                                        child: const Text('Akui'),
                                      ),
                                    )
                                  else
                                    const StatusPill(
                                      label: 'Belum diakui',
                                      color: warnAmber,
                                    ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
          ),
        ),
      ],
    ),
  );
}
