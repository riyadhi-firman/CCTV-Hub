import 'package:flutter/material.dart';
import 'api.dart';
import 'events_page.dart';
import 'home_page.dart';
import 'ui.dart';

class DmssShell extends StatefulWidget {
  const DmssShell({super.key, required this.api});
  final CctvApi api;
  @override
  State<DmssShell> createState() => _DmssShellState();
}

class _DmssShellState extends State<DmssShell> {
  int tab = 0;
  final labels = const ['Home', 'Events', 'Profile'];
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        labels[tab],
        style: const TextStyle(fontWeight: FontWeight.w800),
      ),
      actions: [
        IconButton(
          onPressed: () => Navigator.push(
            context,
            MaterialPageRoute(builder: (_) => EventsPage(api: widget.api)),
          ),
          icon: const Icon(Icons.notifications_none_rounded),
        ),
      ],
    ),
    body: IndexedStack(
      index: tab,
      children: [
        HomePage(api: widget.api),
        EventsPage(api: widget.api),
        _Profile(api: widget.api),
      ],
    ),
    bottomNavigationBar: NavigationBar(
      selectedIndex: tab,
      onDestinationSelected: (i) => setState(() => tab = i),
      destinations: const [
        NavigationDestination(icon: Icon(Icons.home_rounded), label: 'Home'),
        NavigationDestination(
          icon: Icon(Icons.notifications_none),
          label: 'Events',
        ),
        NavigationDestination(
          icon: Icon(Icons.person_outline),
          label: 'Profile',
        ),
      ],
    ),
  );
}

class _Profile extends StatelessWidget {
  const _Profile({required this.api});
  final CctvApi api;
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(20),
    children: [
      const HubBrand(),
      const SizedBox(height: 30),
      Card(
        child: ListTile(
          leading: const Icon(Icons.lock_outline),
          title: const Text('Secure session'),
          subtitle: const Text(
            'Your account is protected by token authentication',
          ),
        ),
      ),
      const SizedBox(height: 12),
      OutlinedButton.icon(
        onPressed: () async {
          await api.clearSession();
          if (context.mounted) Navigator.popUntil(context, (r) => r.isFirst);
        },
        icon: const Icon(Icons.logout),
        label: const Text('Sign out'),
      ),
    ],
  );
}
