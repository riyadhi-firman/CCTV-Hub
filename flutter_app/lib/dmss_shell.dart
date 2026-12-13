import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'api.dart';
import 'events_page.dart';
import 'feature_api.dart';
import 'home_page.dart';
import 'live_grid_page.dart';
import 'ui.dart';

class DmssShell extends StatefulWidget {
  const DmssShell({
    super.key,
    required this.api,
    required this.onLogout,
    required this.onCheckUpdates,
  });
  final CctvApi api;
  final Future<void> Function() onLogout;
  final Future<void> Function({bool manual}) onCheckUpdates;

  @override
  State<DmssShell> createState() => _DmssShellState();
}

class _DmssShellState extends State<DmssShell> {
  int index = 0;

  @override
  Widget build(BuildContext context) => Scaffold(
    body: IndexedStack(
      index: index,
      children: [
        HomePage(api: widget.api),
        Scaffold(
          appBar: AppBar(title: const Text('Live Grid')),
          body: LiveGridPage(api: widget.api, embedded: true),
        ),
        EventsPage(api: widget.api),
        _ProfilePage(
          api: widget.api,
          onLogout: widget.onLogout,
          onCheckUpdates: widget.onCheckUpdates,
        ),
      ],
    ),
    bottomNavigationBar: NavigationBar(
      selectedIndex: index,
      onDestinationSelected: (i) => setState(() => index = i),
      destinations: const [
        NavigationDestination(
          icon: Icon(Icons.home_outlined),
          selectedIcon: Icon(Icons.home_rounded),
          label: 'Beranda',
        ),
        NavigationDestination(
          icon: Icon(Icons.grid_view_outlined),
          selectedIcon: Icon(Icons.grid_view_rounded),
          label: 'Live Grid',
        ),
        NavigationDestination(
          icon: Icon(Icons.notifications_outlined),
          selectedIcon: Icon(Icons.notifications_rounded),
          label: 'Event',
        ),
        NavigationDestination(
          icon: Icon(Icons.person_outline_rounded),
          selectedIcon: Icon(Icons.person_rounded),
          label: 'Profil',
        ),
      ],
    ),
  );
}

class _ProfilePage extends StatefulWidget {
  const _ProfilePage({
    required this.api,
    required this.onLogout,
    required this.onCheckUpdates,
  });
  final CctvApi api;
  final Future<void> Function() onLogout;
  final Future<void> Function({bool manual}) onCheckUpdates;

  @override
  State<_ProfilePage> createState() => _ProfilePageState();
}

class _ProfilePageState extends State<_ProfilePage> {
  Map<String, dynamic>? user;
  Map<String, dynamic>? publicSettings;
  String appVersion = '-';
  bool checkingUpdate = false;

  @override
  void initState() {
    super.initState();
    user = widget.api.currentUser;
    _loadInfo();
  }

  Future<void> _loadInfo() async {
    try {
      final info = await PackageInfo.fromPlatform();
      if (mounted) {
        setState(
          () => appVersion = '${info.version} (build ${info.buildNumber})',
        );
      }
    } catch (_) {}
    try {
      final me = await widget.api.me();
      final pub = await widget.api.publicSettings();
      if (mounted) {
        setState(() {
          user = me;
          publicSettings = pub;
        });
      }
    } catch (_) {}
  }

  Future<void> _editServerUrl() async {
    final ctrl = TextEditingController(text: widget.api.baseUrl);
    final updated = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: panel,
        title: const Text('Alamat Server CCTV Hub'),
        content: TextField(
          controller: ctrl,
          keyboardType: TextInputType.url,
          decoration: const InputDecoration(
            hintText: 'http://103.142.194.81:3000',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Batal'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, ctrl.text),
            child: const Text('Simpan'),
          ),
        ],
      ),
    );
    if (updated != null && updated.trim().isNotEmpty && mounted) {
      await widget.api.setServerUrl(updated);
      setState(() {});
      await _loadInfo();
    }
  }

  @override
  Widget build(BuildContext context) {
    final displayName =
        '${user?['display_name'] ?? user?['username'] ?? 'Pengguna'}';
    final username = '${user?['username'] ?? '-'}';
    final role = '${user?['role'] ?? widget.api.role}'.toUpperCase();
    final appTitle = '${publicSettings?['app_title'] ?? 'CCTV Hub'}';

    return Scaffold(
      appBar: AppBar(title: const Text('Akun & Sistem')),
      body: RefreshIndicator(
        onRefresh: _loadInfo,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(18),
                child: Row(
                  children: [
                    Container(
                      width: 54,
                      height: 54,
                      decoration: BoxDecoration(
                        gradient: const LinearGradient(
                          colors: [accent, accentDeep],
                        ),
                        borderRadius: BorderRadius.circular(16),
                      ),
                      child: Center(
                        child: Text(
                          displayName.isNotEmpty
                              ? displayName[0].toUpperCase()
                              : 'U',
                          style: const TextStyle(
                            fontSize: 22,
                            fontWeight: FontWeight.w900,
                            color: Colors.white,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            displayName,
                            style: const TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            '@$username',
                            style: const TextStyle(
                              fontSize: 13,
                              color: Colors.white54,
                            ),
                          ),
                        ],
                      ),
                    ),
                    StatusPill(
                      label: role,
                      color: widget.api.isAdmin
                          ? accent
                          : (widget.api.canWrite ? onlineGreen : warnAmber),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),
            Card(
              child: Column(
                children: [
                  ListTile(
                    leading: const Icon(Icons.lan_rounded, color: accent),
                    title: const Text('Server Backend'),
                    subtitle: Text(widget.api.baseUrl),
                    trailing: const Icon(Icons.edit_outlined, size: 18),
                    onTap: _editServerUrl,
                  ),
                  const Divider(height: 1, color: panelBorder),
                  ListTile(
                    leading: const Icon(Icons.shield_outlined, color: accent),
                    title: const Text('Nama Sistem'),
                    subtitle: Text(appTitle),
                  ),
                  const Divider(height: 1, color: panelBorder),
                  ListTile(
                    leading:
                        const Icon(Icons.android_rounded, color: onlineGreen),
                    title: const Text('Versi Aplikasi'),
                    subtitle: Text(appVersion),
                    trailing: checkingUpdate
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : TextButton(
                            onPressed: () async {
                              setState(() => checkingUpdate = true);
                              await widget.onCheckUpdates(manual: true);
                              if (mounted) {
                                setState(() => checkingUpdate = false);
                              }
                            },
                            child: const Text('Cek Update'),
                          ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 18),
            OutlinedButton.icon(
              onPressed: widget.onLogout,
              icon: const Icon(Icons.logout_rounded, color: Colors.redAccent),
              label: const Text(
                'Keluar dari Akun',
                style: TextStyle(color: Colors.redAccent),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
