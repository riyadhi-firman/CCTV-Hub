import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';

class EventsPage extends StatefulWidget {
  const EventsPage({super.key, required this.api});
  final CctvApi api;
  @override
  State<EventsPage> createState() => _EventsPageState();
}

class _EventsPageState extends State<EventsPage> {
  List<Map<String, dynamic>> rows = [];
  String? error;
  bool busy = true;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      rows = await widget.api.events();
    } catch (e) {
      error = e.toString();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Events')),
    body: busy
        ? const Center(child: CircularProgressIndicator())
        : error != null
        ? Center(child: Text(error!))
        : RefreshIndicator(
            onRefresh: load,
            child: ListView.builder(
              itemCount: rows.length,
              itemBuilder: (context, i) {
                final event = rows[i];
                final id = '${event['id'] ?? ''}';
                return Card(
                  child: ListTile(
                    leading: const Icon(
                      Icons.warning_amber_rounded,
                      color: Colors.orange,
                    ),
                    title: Text(
                      '${event['type'] ?? event['event_type'] ?? 'Event'}',
                    ),
                    subtitle: Text(
                      '${event['message'] ?? event['description'] ?? event['created_at'] ?? ''}',
                    ),
                    trailing: event['acknowledged'] == true
                        ? const Icon(Icons.done)
                        : IconButton(
                            icon: const Icon(Icons.done_outline),
                            onPressed: id.isEmpty
                                ? null
                                : () async {
                                    await widget.api.ackEvent(id);
                                    load();
                                  },
                          ),
                  ),
                );
              },
            ),
          ),
  );
}
