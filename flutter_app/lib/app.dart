import 'package:flutter/material.dart';

class CctvHubApp extends StatelessWidget {
  const CctvHubApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'CCTV Hub',
    theme: ThemeData(
      brightness: Brightness.dark,
      scaffoldBackgroundColor: const Color(0xFF0B0F14),
      colorScheme: ColorScheme.fromSeed(
        seedColor: const Color(0xFF3B82F6),
        brightness: Brightness.dark,
      ),
      useMaterial3: true,
    ),
    home: const DashboardPage(),
  );
}

class DashboardPage extends StatefulWidget {
  const DashboardPage({super.key});
  @override
  State<DashboardPage> createState() => _DashboardPageState();
}

class _DashboardPageState extends State<DashboardPage> {
  int tab = 0;
  final labels = const [
    'Dashboard',
    'Live View',
    'Playback',
    'Devices',
    'Settings',
  ];
  final icons = const [
    Icons.grid_view_rounded,
    Icons.videocam_rounded,
    Icons.movie_rounded,
    Icons.dns_rounded,
    Icons.settings_rounded,
  ];
  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Row(
        children: [
          NavigationRail(
            selectedIndex: tab,
            onDestinationSelected: (v) => setState(() => tab = v),
            backgroundColor: const Color(0xFF11161D),
            leading: const Padding(
              padding: EdgeInsets.symmetric(vertical: 20),
              child: CircleAvatar(
                backgroundColor: Color(0xFF2563EB),
                child: Icon(Icons.shield_rounded),
              ),
            ),
            labelType: NavigationRailLabelType.all,
            destinations: [
              for (var i = 0; i < labels.length; i++)
                NavigationRailDestination(
                  icon: Icon(icons[i]),
                  label: Text(labels[i]),
                ),
            ],
          ),
          Expanded(child: _page()),
        ],
      ),
    ),
  );
  Widget _page() => CustomScrollView(
    slivers: [
      SliverAppBar(
        pinned: true,
        backgroundColor: const Color(0xFF0B0F14),
        title: Text(
          labels[tab],
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            onPressed: () {},
            icon: const Icon(Icons.notifications_none_rounded),
          ),
          const Padding(
            padding: EdgeInsets.only(right: 20),
            child: CircleAvatar(radius: 17, child: Text('A')),
          ),
        ],
      ),
      SliverPadding(
        padding: const EdgeInsets.all(24),
        sliver: SliverList(
          delegate: SliverChildListDelegate([
            Text(
              'Selamat datang kembali',
              style: TextStyle(color: Colors.blue.shade300),
            ),
            const SizedBox(height: 6),
            const Text(
              'CCTV Hub Overview',
              style: TextStyle(fontSize: 28, fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 24),
            _stats(),
            const SizedBox(height: 24),
            const Text(
              'Live cameras',
              style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 12),
            _cameras(),
          ]),
        ),
      ),
    ],
  );
  Widget _stats() => Row(
    children: [
      _stat('Total Devices', '12', Icons.dns_rounded, Colors.blue),
      const SizedBox(width: 12),
      _stat('Online', '10', Icons.check_circle_rounded, Colors.green),
      const SizedBox(width: 12),
      _stat('Alerts', '03', Icons.warning_amber_rounded, Colors.orange),
    ],
  );
  Widget _stat(
    String title,
    String value,
    IconData icon,
    MaterialColor color,
  ) => Expanded(
    child: Card(
      color: const Color(0xFF151C25),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: color.shade300),
            const SizedBox(height: 12),
            Text(
              value,
              style: const TextStyle(fontSize: 25, fontWeight: FontWeight.bold),
            ),
            Text(title, style: TextStyle(color: Colors.grey.shade400)),
          ],
        ),
      ),
    ),
  );
  Widget _cameras() => GridView.builder(
    shrinkWrap: true,
    physics: const NeverScrollableScrollPhysics(),
    itemCount: 4,
    gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
      crossAxisCount: 2,
      crossAxisSpacing: 12,
      mainAxisSpacing: 12,
      childAspectRatio: 1.65,
    ),
    itemBuilder: (_, i) => Card(
      color: const Color(0xFF151C25),
      child: Stack(
        children: [
          Container(
            decoration: const BoxDecoration(
              gradient: LinearGradient(
                colors: [Color(0xFF172554), Color(0xFF0F172A)],
              ),
            ),
          ),
          const Center(
            child: Icon(
              Icons.videocam_rounded,
              size: 42,
              color: Colors.white24,
            ),
          ),
          Positioned(left: 12, bottom: 10, child: Text('Camera ${i + 1}')),
          const Positioned(
            right: 12,
            top: 10,
            child: Text('● Online', style: TextStyle(color: Colors.green)),
          ),
        ],
      ),
    ),
  );
}
