import 'package:flutter/material.dart';
import 'api.dart';
import 'features_page.dart';
import 'events_page.dart';

class LiveCctvApp extends StatelessWidget {
  const LiveCctvApp({super.key});
  @override Widget build(BuildContext context) => MaterialApp(debugShowCheckedModeBanner: false, title: 'CCTV Hub', theme: ThemeData(brightness: Brightness.dark, colorScheme: ColorScheme.fromSeed(seedColor: Colors.blue, brightness: Brightness.dark), useMaterial3: true), home: const ConnectionPage());
}

class ConnectionPage extends StatefulWidget { const ConnectionPage({super.key}); @override State<ConnectionPage> createState() => _ConnectionPageState(); }
class _ConnectionPageState extends State<ConnectionPage> {
  final url = TextEditingController();
  final user = TextEditingController(text: 'admin');
  final pass = TextEditingController();
  String? error; bool busy = false;
  Future<void> connect() async { setState(() { busy = true; error = null; }); final api = CctvApi(url.text.trim()); try { await api.login(user.text.trim(), pass.text); if (!mounted) return; Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => DevicePage(api: api))); } catch (e) { setState(() => error = e.toString()); } finally { if (mounted) setState(() => busy = false); } }
  @override
  Widget build(BuildContext context) {
    return Scaffold(body: Padding(padding: const EdgeInsets.all(24), child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
      const Icon(Icons.shield_rounded, size: 64, color: Colors.blue),
      const Text('CCTV Hub', style: TextStyle(fontSize: 28, fontWeight: FontWeight.bold)),
      TextField(controller: url, decoration: const InputDecoration(labelText: 'Server URL')),
      TextField(controller: user, decoration: const InputDecoration(labelText: 'Username')),
      TextField(controller: pass, obscureText: true, decoration: const InputDecoration(labelText: 'Password')),
      if (error != null) Text(error!, style: const TextStyle(color: Colors.redAccent)),
      const SizedBox(height: 16), FilledButton(onPressed: busy ? null : connect, child: Text(busy ? 'Connecting...' : 'Connect'))
    ])));
  }
}

class DevicePage extends StatefulWidget {
  const DevicePage({super.key, required this.api});
  final CctvApi api;
  @override State<DevicePage> createState() => _DevicePageState();
}

class _DevicePageState extends State<DevicePage> {
  late final DeviceStore store;
  @override void initState() { super.initState(); store = DeviceStore(widget.api)..load(); }
  @override Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('CCTV Hub'), actions: [
      IconButton(icon: const Icon(Icons.notifications), onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => EventsPage(api: widget.api)))),
      IconButton(icon: const Icon(Icons.videocam), onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ChannelsPage(api: widget.api)))),
    ]),
    body: AnimatedBuilder(animation: store, builder: (context, child) {
      if (store.loading) return const Center(child: CircularProgressIndicator());
      if (store.error != null) return Center(child: Text(store.error!));
      if (store.items.isEmpty) return const Center(child: Text('No devices'));
      return RefreshIndicator(onRefresh: store.load, child: ListView.builder(itemCount: store.items.length, itemBuilder: (context, i) {
        final d = store.items[i]; final online = d['status'] == 'online';
        return ListTile(leading: Icon(Icons.videocam, color: online ? Colors.green : Colors.grey), title: Text('${d['name'] ?? 'Camera'}'), subtitle: Text('${d['host'] ?? ''}:${d['port'] ?? ''} • ${d['status'] ?? 'unknown'}'), trailing: Text('${d['channel_count'] ?? 0} ch'));
      }));
    }),
  );
}
