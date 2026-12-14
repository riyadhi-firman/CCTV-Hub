import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';
import 'api.dart';
import 'dmss_shell.dart';
import 'ui.dart';

class LiveCctvApp extends StatefulWidget {
  const LiveCctvApp({super.key});
  @override
  State<LiveCctvApp> createState() => _LiveCctvAppState();
}

class _LiveCctvAppState extends State<LiveCctvApp> {
  final GlobalKey<NavigatorState> _navKey = GlobalKey<NavigatorState>();
  CctvApi? api;
  bool signedIn = false;
  bool booting = true;

  @override
  void initState() {
    super.initState();
    _boot();
  }

  Future<void> _boot() async {
    final instance = await CctvApi.create();
    final ok = await instance.restoreSession();
    if (!mounted) return;
    setState(() {
      api = instance;
      signedIn = ok;
      booting = false;
    });
    _checkUpdates(manual: false);
  }

  Future<void> _checkUpdates({bool manual = false}) async {
    final client = api;
    if (client == null) return;
    try {
      final info = await PackageInfo.fromPlatform();
      final currentBuild = int.tryParse(info.buildNumber) ?? 1;
      final res = await http
          .get(Uri.parse('${client.baseUrl}/downloads/version.json'))
          .timeout(const Duration(seconds: 6));
      if (res.statusCode != 200) {
        if (manual && _navKey.currentContext != null) {
          ScaffoldMessenger.of(_navKey.currentContext!).showSnackBar(
            const SnackBar(content: Text('Gagal memeriksa versi pembaruan')),
          );
        }
        return;
      }
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      final latestBuild = (data['build'] as num?)?.toInt() ?? 0;
      final latestVersion = data['version'] as String? ?? '';
      final artifactUrl = switch (defaultTargetPlatform) {
        TargetPlatform.windows => data['windows_installer_url'] as String? ??
            data['windows_portable_url'] as String?,
        _ => data['apk_url'] as String? ?? '/downloads/CCTV-Hub-flutter.apk',
      };
      final releaseNotes =
          data['notes'] as String? ?? 'Tersedia versi aplikasi yang lebih baru.';

      if (latestBuild > currentBuild && mounted && artifactUrl != null) {
        final ctx = _navKey.currentContext;
        if (ctx != null && ctx.mounted) {
          showDialog<void>(
            context: ctx,
            builder: (dialogCtx) => AlertDialog(
              backgroundColor: panel,
              title: const Text('Pembaruan Tersedia'),
              content: Text(
                'Versi $latestVersion (Build $latestBuild) sudah tersedia.\n\n$releaseNotes',
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(dialogCtx),
                  child: const Text('Nanti'),
                ),
                FilledButton(
                  onPressed: () async {
                    Navigator.pop(dialogCtx);
                    final fullUrl = artifactUrl.startsWith('http')
                        ? artifactUrl
                        : '${client.baseUrl}$artifactUrl';
                    await launchUrl(
                      Uri.parse(fullUrl),
                      mode: LaunchMode.externalApplication,
                    );
                  },
                  child: const Text('Unduh & Perbarui'),
                ),
              ],
            ),
          );
        }
      } else if (manual && _navKey.currentContext != null) {
        ScaffoldMessenger.of(_navKey.currentContext!).showSnackBar(
          SnackBar(
            content: Text(
              'Aplikasi sudah versi terbaru (${info.version} build $currentBuild)',
            ),
          ),
        );
      }
    } catch (_) {
      if (manual && _navKey.currentContext != null) {
        ScaffoldMessenger.of(_navKey.currentContext!).showSnackBar(
          const SnackBar(content: Text('Tidak dapat terhubung ke server update')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    navigatorKey: _navKey,
    debugShowCheckedModeBanner: false,
    title: 'CCTV Hub',
    theme: hubTheme(),
    home: booting || api == null
        ? const Scaffold(
            body: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  HubBrand(large: true),
                  SizedBox(height: 22),
                  CircularProgressIndicator(),
                ],
              ),
            ),
          )
        : signedIn
        ? DmssShell(
            api: api!,
            onCheckUpdates: _checkUpdates,
            onLogout: () async {
              await api!.clearSession();
              if (mounted) setState(() => signedIn = false);
            },
          )
        : _LoginScreen(
            api: api!,
            onSuccess: () => setState(() => signedIn = true),
          ),
  );
}

class _LoginScreen extends StatefulWidget {
  const _LoginScreen({required this.api, required this.onSuccess});
  final CctvApi api;
  final VoidCallback onSuccess;
  @override
  State<_LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<_LoginScreen> {
  final userCtrl = TextEditingController();
  final passCtrl = TextEditingController();
  late final serverCtrl = TextEditingController(text: widget.api.baseUrl);
  bool loading = false;
  bool obscure = true;
  bool showServerField = false;
  String? error;

  @override
  void dispose() {
    userCtrl.dispose();
    passCtrl.dispose();
    serverCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final u = userCtrl.text.trim();
    final p = passCtrl.text;
    if (u.isEmpty || p.isEmpty) {
      setState(() => error = 'Username dan password wajib diisi');
      return;
    }
    setState(() {
      loading = true;
      error = null;
    });
    try {
      await widget.api.setServerUrl(serverCtrl.text);
      await widget.api.login(u, p);
      widget.onSuccess();
    } catch (e) {
      if (mounted) {
        setState(() {
          error = e.toString().replaceFirst('Exception: ', '');
          loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Card(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const HubBrand(large: true),
                    const SizedBox(height: 10),
                    const Text(
                      'Masuk untuk memantau DVR/NVR, live grid kamera, playback rekaman, dan kontrol PTZ.',
                      style: TextStyle(color: Colors.white60, fontSize: 13),
                    ),
                    const SizedBox(height: 22),
                    TextField(
                      controller: userCtrl,
                      textInputAction: TextInputAction.next,
                      decoration: const InputDecoration(
                        labelText: 'Username',
                        prefixIcon: Icon(Icons.person_outline_rounded),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: passCtrl,
                      obscureText: obscure,
                      onSubmitted: (_) => loading ? null : _submit(),
                      decoration: InputDecoration(
                        labelText: 'Password',
                        prefixIcon: const Icon(Icons.lock_outline_rounded),
                        suffixIcon: IconButton(
                          onPressed: () => setState(() => obscure = !obscure),
                          icon: Icon(
                            obscure
                                ? Icons.visibility_outlined
                                : Icons.visibility_off_outlined,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(height: 10),
                    Align(
                      alignment: Alignment.centerRight,
                      child: TextButton.icon(
                        onPressed: () =>
                            setState(() => showServerField = !showServerField),
                        icon: const Icon(Icons.settings_ethernet, size: 16),
                        label: Text(
                          showServerField
                              ? 'Sembunyikan server'
                              : 'Ubah alamat server',
                        ),
                      ),
                    ),
                    if (showServerField) ...[
                      TextField(
                        controller: serverCtrl,
                        keyboardType: TextInputType.url,
                        decoration: const InputDecoration(
                          labelText: 'Alamat Server',
                          hintText: 'http://103.142.194.81:3000',
                          prefixIcon: Icon(Icons.lan_rounded),
                        ),
                      ),
                      const SizedBox(height: 10),
                    ],
                    if (error != null) ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: alertRed.withValues(alpha: .12),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Text(
                          error!,
                          style: const TextStyle(
                            color: Colors.redAccent,
                            fontSize: 13,
                          ),
                        ),
                      ),
                      const SizedBox(height: 12),
                    ],
                    FilledButton(
                      onPressed: loading ? null : _submit,
                      child: Text(loading ? 'Memverifikasi...' : 'Masuk'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
