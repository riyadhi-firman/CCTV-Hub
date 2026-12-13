import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';
import 'api.dart';
import 'features_page.dart';
import 'events_page.dart';
import 'ui.dart';
import 'metric_card.dart';
import 'dmss_shell.dart';

class LiveCctvApp extends StatelessWidget {
  const LiveCctvApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'CCTV Hub',
    theme: hubTheme(),
    home: const StartupPage(),
  );
}

class StartupPage extends StatefulWidget {
  const StartupPage({super.key});
  @override
  State<StartupPage> createState() => _StartupPageState();
}

class _StartupPageState extends State<StartupPage> {
  @override
  void initState() {
    super.initState();
    _start();
  }

  Future<void> _start() async {
    final api = CctvApi.defaultServer();
    final info = await PackageInfo.fromPlatform();
    try {
      final res = await http.get(
        Uri.parse('${api.baseUrl}/downloads/version.json'),
      );
      final latest = jsonDecode(res.body) as Map<String, dynamic>;
      if (res.statusCode == 200 &&
          (latest['build'] as int? ?? 0) > int.parse(info.buildNumber) &&
          mounted) {
        await showDialog<void>(
          context: context,
          builder: (_) => AlertDialog(
            title: const Text('Update tersedia'),
            content: Text('Versi ${latest['version']} tersedia.'),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Nanti'),
              ),
              FilledButton(
                onPressed: () {
                  launchUrl(
                    Uri.parse('${api.baseUrl}${latest['apk_url']}'),
                    mode: LaunchMode.externalApplication,
                  );
                  Navigator.pop(context);
                },
                child: const Text('Update'),
              ),
            ],
          ),
        );
      }
    } catch (_) {}
    if (await api.restoreSession() && mounted) {
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(builder: (_) => DmssShell(api: api)),
      );
    } else if (mounted) {
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(builder: (_) => const ConnectionPage()),
      );
    }
  }

  @override
  Widget build(BuildContext context) =>
      const Scaffold(body: Center(child: CircularProgressIndicator()));
}

class ConnectionPage extends StatefulWidget {
  const ConnectionPage({super.key});
  @override
  State<ConnectionPage> createState() => _ConnectionPageState();
}

class _ConnectionPageState extends State<ConnectionPage> {
  final user = TextEditingController(text: 'admin');
  final pass = TextEditingController();
  String? error;
  bool busy = false;
  Future<void> connect() async {
    setState(() {
      busy = true;
      error = null;
    });
    final api = CctvApi.defaultServer();
    try {
      await api.login(user.text.trim(), pass.text);
      if (!mounted) return;
      Navigator.pushReplacement(
        context,
        MaterialPageRoute(builder: (_) => DmssShell(api: api)),
      );
    } catch (e) {
      setState(() => error = e.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(28),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 430),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Center(child: HubBrand(large: true)),
                const SizedBox(height: 56),
                const Text(
                  'Welcome back',
                  style: TextStyle(fontSize: 30, fontWeight: FontWeight.w900),
                ),
                const SizedBox(height: 8),
                const Text(
                  'Sign in to monitor your cameras securely.',
                  style: TextStyle(color: Colors.white60),
                ),
                const SizedBox(height: 32),
                TextField(
                  controller: user,
                  decoration: const InputDecoration(
                    prefixIcon: Icon(Icons.person_outline),
                    labelText: 'Username',
                  ),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: pass,
                  obscureText: true,
                  decoration: const InputDecoration(
                    prefixIcon: Icon(Icons.lock_outline),
                    labelText: 'Password',
                  ),
                ),
                if (error != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 14),
                    child: Text(
                      error!,
                      style: const TextStyle(color: Colors.redAccent),
                    ),
                  ),
                const SizedBox(height: 24),
                FilledButton(
                  onPressed: busy ? null : connect,
                  child: Text(busy ? 'Signing in...' : 'Sign in'),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class DevicePage extends StatefulWidget {
  const DevicePage({super.key, required this.api});
  final CctvApi api;
  @override
  State<DevicePage> createState() => _DevicePageState();
}

class _DevicePageState extends State<DevicePage> {
  late final DeviceStore store;
  @override
  void initState() {
    super.initState();
    store = DeviceStore(widget.api)..load();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const HubBrand(),
      actions: [
        IconButton(
          icon: const Icon(Icons.notifications),
          onPressed: () => Navigator.push(
            context,
            MaterialPageRoute(builder: (_) => EventsPage(api: widget.api)),
          ),
        ),
        IconButton(
          icon: const Icon(Icons.videocam),
          onPressed: () => Navigator.push(
            context,
            MaterialPageRoute(builder: (_) => ChannelsPage(api: widget.api)),
          ),
        ),
        IconButton(
          icon: const Icon(Icons.logout),
          onPressed: () async {
            final navigator = Navigator.of(context);
            await widget.api.clearSession();
            if (!mounted) return;
            navigator.pushAndRemoveUntil(
              MaterialPageRoute(builder: (_) => const ConnectionPage()),
              (_) => false,
            );
          },
        ),
      ],
    ),
    body: AnimatedBuilder(
      animation: store,
      builder: (context, child) {
        if (store.loading)
          return const Center(child: CircularProgressIndicator());
        if (store.error != null) return Center(child: Text(store.error!));
        if (store.items.isEmpty) return const Center(child: Text('No devices'));
        return RefreshIndicator(
          onRefresh: store.load,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(18, 8, 18, 24),
            children: [
              const Text(
                'Overview',
                style: TextStyle(fontSize: 30, fontWeight: FontWeight.w900),
              ),
              const SizedBox(height: 6),
              const Text(
                'Your camera network at a glance',
                style: TextStyle(color: Colors.white60),
              ),
              const SizedBox(height: 24),
              Row(
                children: [
                  Expanded(
                    child: MetricCard(
                      label: 'DEVICES',
                      value: '${store.items.length}',
                      icon: Icons.devices_other,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: MetricCard(
                      label: 'ONLINE',
                      value:
                          '${store.items.where((d) => d['status'] == 'online').length}',
                      icon: Icons.wifi,
                      color: Colors.greenAccent,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 28),
              const Text(
                'Your devices',
                style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 12),
              ...store.items.map((d) {
                final online = d['status'] == 'online';
                return Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Card(
                    child: ListTile(
                      contentPadding: const EdgeInsets.all(16),
                      leading: CircleAvatar(
                        backgroundColor: online
                            ? Colors.green.withValues(alpha: .16)
                            : Colors.white10,
                        child: Icon(
                          Icons.videocam_rounded,
                          color: online ? Colors.greenAccent : Colors.white38,
                        ),
                      ),
                      title: Text(
                        '${d['name'] ?? 'Camera'}',
                        style: const TextStyle(fontWeight: FontWeight.w800),
                      ),
                      subtitle: Text(
                        '${d['host'] ?? ''}:${d['port'] ?? ''}  •  ${d['channel_count'] ?? 0} channels',
                      ),
                      trailing: Container(
                        width: 10,
                        height: 10,
                        decoration: BoxDecoration(
                          color: online ? Colors.greenAccent : Colors.white24,
                          shape: BoxShape.circle,
                        ),
                      ),
                    ),
                  ),
                );
              }),
            ],
          ),
        );
      },
    ),
  );
}
