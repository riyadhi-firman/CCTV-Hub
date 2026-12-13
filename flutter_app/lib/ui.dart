import 'package:flutter/material.dart';

const ink = Color(0xFF07111F);
const panel = Color(0xFF101D2D);
const accent = Color(0xFF38BDF8);

ThemeData hubTheme() => ThemeData(
  brightness: Brightness.dark,
  useMaterial3: true,
  scaffoldBackgroundColor: ink,
  colorScheme: ColorScheme.fromSeed(
    seedColor: accent,
    brightness: Brightness.dark,
  ),
  appBarTheme: const AppBarTheme(
    backgroundColor: ink,
    elevation: 0,
    centerTitle: false,
  ),
  navigationBarTheme: NavigationBarThemeData(
    backgroundColor: panel,
    indicatorColor: accent.withValues(alpha: .18),
    labelTextStyle: WidgetStatePropertyAll(
      TextStyle(fontWeight: FontWeight.w700),
    ),
  ),
  cardTheme: CardThemeData(
    color: panel,
    elevation: 0,
    margin: EdgeInsets.zero,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
  ),
  inputDecorationTheme: InputDecorationTheme(
    filled: true,
    fillColor: panel,
    border: OutlineInputBorder(
      borderRadius: BorderRadius.circular(16),
      borderSide: BorderSide.none,
    ),
    focusedBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(16),
      borderSide: const BorderSide(color: accent),
    ),
  ),
  filledButtonTheme: FilledButtonThemeData(
    style: FilledButton.styleFrom(
      minimumSize: const Size.fromHeight(54),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      backgroundColor: accent,
      foregroundColor: ink,
      textStyle: const TextStyle(fontWeight: FontWeight.w800),
    ),
  ),
);

class HubBrand extends StatelessWidget {
  const HubBrand({super.key, this.large = false});
  final bool large;
  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Container(
        width: large ? 52 : 38,
        height: large ? 52 : 38,
        decoration: BoxDecoration(
          color: accent,
          borderRadius: BorderRadius.circular(16),
        ),
        child: Icon(Icons.shield_rounded, color: ink, size: large ? 32 : 24),
      ),
      const SizedBox(width: 12),
      Text(
        'CCTV Hub',
        style: TextStyle(
          fontSize: large ? 30 : 20,
          fontWeight: FontWeight.w900,
          letterSpacing: -0.8,
        ),
      ),
    ],
  );
}
