import 'package:flutter/material.dart';
import 'api.dart';
import 'recorder_detail_page.dart';

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.api});
  final CctvApi api;
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  late final DeviceStore store;
  @override
  void initState() {
    super.initState();
    store = DeviceStore(widget.api)..load();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: store,
    builder: (context, child) {
      if (store.loading) {
        return const Center(child: CircularProgressIndicator());
      }
      if (store.error != null) return Center(child: Text(store.error!));
      return RefreshIndicator(
        onRefresh: store.load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(18, 18, 18, 28),
          children: [
            const Text(
              'Home',
              style: TextStyle(fontSize: 32, fontWeight: FontWeight.w900),
            ),
            const SizedBox(height: 6),
            const Text(
              'Your recorders and camera systems',
              style: TextStyle(color: Colors.white60),
            ),
            const SizedBox(height: 24),
            if (store.items.isEmpty)
              const Card(
                child: Padding(
                  padding: EdgeInsets.all(28),
                  child: Center(child: Text('No DVR/NVR added')),
                ),
              ),
            ...store.items.map((d) => _RecorderCard(api: widget.api, data: d)),
          ],
        ),
      );
    },
  );
}

class _RecorderCard extends StatelessWidget {
  const _RecorderCard({required this.api, required this.data});
  final CctvApi api;
  final Map<String, dynamic> data;
  @override
  Widget build(BuildContext context) {
    final online = data['status'] == 'online';
    final channels = data['channel_count'] ?? 0;
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Card(
        child: InkWell(
          borderRadius: BorderRadius.circular(20),
          onTap: () => Navigator.push(
            context,
            MaterialPageRoute(
              builder: (_) => RecorderDetailPage(api: api, device: data),
            ),
          ),
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    CircleAvatar(
                      radius: 26,
                      backgroundColor: online
                          ? Colors.green.withValues(alpha: .16)
                          : Colors.white10,
                      child: Icon(
                        Icons.dvr_rounded,
                        color: online ? Colors.greenAccent : Colors.white38,
                        size: 28,
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${data['name'] ?? 'DVR / NVR'}',
                            style: const TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            '${data['host'] ?? ''}:${data['port'] ?? ''}',
                            style: const TextStyle(color: Colors.white54),
                          ),
                        ],
                      ),
                    ),
                    Container(
                      width: 10,
                      height: 10,
                      decoration: BoxDecoration(
                        color: online ? Colors.greenAccent : Colors.white24,
                        shape: BoxShape.circle,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 20),
                Row(
                  children: [
                    Expanded(
                      child: _Stat(
                        label: 'STATUS',
                        value: online ? 'Online' : 'Offline',
                      ),
                    ),
                    Expanded(
                      child: _Stat(label: 'CHANNELS', value: '$channels'),
                    ),
                    Expanded(
                      child: _Stat(label: 'TYPE', value: 'Recorder'),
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

class _Stat extends StatelessWidget {
  const _Stat({required this.label, required this.value});
  final String label, value;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(
        label,
        style: const TextStyle(
          fontSize: 10,
          color: Colors.white38,
          letterSpacing: 1,
        ),
      ),
      const SizedBox(height: 5),
      Text(value, style: const TextStyle(fontWeight: FontWeight.w700)),
    ],
  );
}
