import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'api.dart';
import 'feature_api.dart';

const ink = Color(0xFF070D16);
const surface = Color(0xFF0F1724);
const panel = Color(0xFF152032);
const panelBorder = Color(0xFF22324A);
const accent = Color(0xFF38BDF8);
const accentDeep = Color(0xFF0284C7);
const onlineGreen = Color(0xFF10B981);
const warnAmber = Color(0xFFF59E0B);
const alertRed = Color(0xFFEF4444);

ThemeData hubTheme() => ThemeData(
  brightness: Brightness.dark,
  useMaterial3: true,
  scaffoldBackgroundColor: ink,
  colorScheme: ColorScheme.fromSeed(
    seedColor: accent,
    brightness: Brightness.dark,
    surface: surface,
  ),
  appBarTheme: const AppBarTheme(
    backgroundColor: ink,
    surfaceTintColor: Colors.transparent,
    elevation: 0,
    centerTitle: false,
    titleTextStyle: TextStyle(
      fontSize: 19,
      fontWeight: FontWeight.w800,
      color: Colors.white,
      letterSpacing: -0.3,
    ),
  ),
  navigationBarTheme: NavigationBarThemeData(
    backgroundColor: surface,
    surfaceTintColor: Colors.transparent,
    height: 68,
    indicatorColor: accent.withValues(alpha: .16),
    iconTheme: WidgetStateProperty.resolveWith((states) {
      final selected = states.contains(WidgetState.selected);
      return IconThemeData(
        color: selected ? accent : Colors.white54,
        size: 23,
      );
    }),
    labelTextStyle: WidgetStateProperty.resolveWith((states) {
      final selected = states.contains(WidgetState.selected);
      return TextStyle(
        fontSize: 11,
        fontWeight: selected ? FontWeight.w800 : FontWeight.w600,
        color: selected ? accent : Colors.white60,
      );
    }),
  ),
  cardTheme: CardThemeData(
    color: panel,
    elevation: 0,
    margin: EdgeInsets.zero,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(18),
      side: const BorderSide(color: panelBorder, width: 1),
    ),
  ),
  inputDecorationTheme: InputDecorationTheme(
    filled: true,
    fillColor: surface,
    contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
    border: OutlineInputBorder(
      borderRadius: BorderRadius.circular(14),
      borderSide: const BorderSide(color: panelBorder),
    ),
    enabledBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(14),
      borderSide: const BorderSide(color: panelBorder),
    ),
    focusedBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(14),
      borderSide: const BorderSide(color: accent, width: 1.5),
    ),
  ),
  filledButtonTheme: FilledButtonThemeData(
    style: FilledButton.styleFrom(
      minimumSize: const Size.fromHeight(50),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      backgroundColor: accent,
      foregroundColor: ink,
      textStyle: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14),
    ),
  ),
  outlinedButtonTheme: OutlinedButtonThemeData(
    style: OutlinedButton.styleFrom(
      minimumSize: const Size.fromHeight(46),
      side: const BorderSide(color: panelBorder),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      foregroundColor: Colors.white,
      textStyle: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
    ),
  ),
  chipTheme: ChipThemeData(
    backgroundColor: surface,
    selectedColor: accent.withValues(alpha: .18),
    side: const BorderSide(color: panelBorder),
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    labelStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
  ),
);

class HubBrand extends StatelessWidget {
  const HubBrand({super.key, this.large = false, this.title = 'CCTV Hub'});
  final bool large;
  final String title;
  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Container(
        width: large ? 54 : 36,
        height: large ? 54 : 36,
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            colors: [accent, accentDeep],
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
          ),
          borderRadius: BorderRadius.circular(large ? 16 : 11),
          boxShadow: [
            BoxShadow(
              color: accent.withValues(alpha: .28),
              blurRadius: 16,
              offset: const Offset(0, 6),
            ),
          ],
        ),
        child: Icon(
          Icons.videocam_rounded,
          color: Colors.white,
          size: large ? 30 : 20,
        ),
      ),
      const SizedBox(width: 12),
      Flexible(
        child: Text(
          title,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            fontSize: large ? 28 : 19,
            fontWeight: FontWeight.w900,
            letterSpacing: -0.6,
          ),
        ),
      ),
    ],
  );
}

class StatusPill extends StatelessWidget {
  const StatusPill({super.key, required this.label, required this.color});
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
    decoration: BoxDecoration(
      color: color.withValues(alpha: .14),
      borderRadius: BorderRadius.circular(999),
      border: Border.all(color: color.withValues(alpha: .35)),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 6,
          height: 6,
          decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        ),
        const SizedBox(width: 6),
        Text(
          label,
          style: TextStyle(
            color: color,
            fontSize: 11,
            fontWeight: FontWeight.w800,
          ),
        ),
      ],
    ),
  );
}

class EmptyStateCard extends StatelessWidget {
  const EmptyStateCard({
    super.key,
    required this.icon,
    required this.title,
    required this.subtitle,
    this.actionLabel,
    this.onAction,
  });
  final IconData icon;
  final String title;
  final String subtitle;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              color: surface,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: panelBorder),
            ),
            child: Icon(icon, color: Colors.white54, size: 28),
          ),
          const SizedBox(height: 14),
          Text(
            title,
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 6),
          Text(
            subtitle,
            textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.white54, fontSize: 13),
          ),
          if (actionLabel != null && onAction != null) ...[
            const SizedBox(height: 16),
            SizedBox(
              width: 180,
              child: OutlinedButton(
                onPressed: onAction,
                child: Text(actionLabel!),
              ),
            ),
          ],
        ],
      ),
    ),
  );
}

class ChannelSnapshotThumb extends StatefulWidget {
  const ChannelSnapshotThumb({
    super.key,
    required this.api,
    required this.deviceId,
    required this.channelNumber,
    this.reloadSeed = 0,
  });
  final CctvApi api;
  final String deviceId;
  final int channelNumber;
  final int reloadSeed;

  @override
  State<ChannelSnapshotThumb> createState() => _ChannelSnapshotThumbState();
}

class _ChannelSnapshotThumbState extends State<ChannelSnapshotThumb> {
  Uint8List? _bytes;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(covariant ChannelSnapshotThumb oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.reloadSeed != widget.reloadSeed ||
        oldWidget.deviceId != widget.deviceId ||
        oldWidget.channelNumber != widget.channelNumber) {
      _load();
    }
  }

  Future<void> _load() async {
    if (mounted) {
      setState(() => _loading = true);
    }
    try {
      final data = await widget.api.snapshotBytes(
        widget.deviceId,
        widget.channelNumber,
      );
      if (mounted) {
        setState(() {
          _bytes = data;
          _loading = false;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _bytes = null;
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_bytes != null && _bytes!.isNotEmpty) {
      return Image.memory(
        _bytes!,
        fit: BoxFit.cover,
        width: double.infinity,
        height: double.infinity,
        errorBuilder: (_, _, _) => _placeholder(),
      );
    }
    return _placeholder();
  }

  Widget _placeholder() => Container(
    color: const Color(0xFF0A121D),
    child: Center(
      child: _loading
          ? const SizedBox(
              width: 20,
              height: 20,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : const Icon(
              Icons.videocam_rounded,
              size: 34,
              color: Colors.white24,
            ),
    ),
  );
}

String formatShortDateTime(dynamic raw) {
  if (raw == null) return '-';
  final parsed = DateTime.tryParse('$raw')?.toLocal();
  if (parsed == null) return '$raw';
  String two(int v) => v.toString().padLeft(2, '0');
  return '${two(parsed.day)}/${two(parsed.month)} ${two(parsed.hour)}:${two(parsed.minute)}';
}

Color deviceStatusColor(String? status) {
  switch (status) {
    case 'online':
      return onlineGreen;
    case 'auth_error':
      return warnAmber;
    case 'offline':
      return alertRed;
    default:
      return Colors.white54;
  }
}

String deviceStatusLabel(String? status) {
  switch (status) {
    case 'online':
      return 'Online';
    case 'auth_error':
      return 'Auth Error';
    case 'offline':
      return 'Offline';
    default:
      return 'Pending';
  }
}
