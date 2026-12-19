import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class CctvApi {
  CctvApi(this.baseUrl);
  static const _accessKey = 'cctv_access_token';
  static const _refreshKey = 'cctv_refresh_token';
  static const defaultBaseUrl = 'https://cctv.mmd.net.id';

  String baseUrl;
  String? accessToken;
  String? refreshToken;
  Map<String, dynamic>? currentUser;

  static Future<CctvApi> create() async => CctvApi(defaultBaseUrl);

  static String normalizeUrl(String raw) {
    final trimmed = raw.trim().replaceAll(RegExp(r'/+$'), '');
    return trimmed.isEmpty ? defaultBaseUrl : trimmed;
  }

  String get role => '${currentUser?['role'] ?? 'viewer'}';
  bool get isAdmin => role == 'admin';
  bool get canWrite => role == 'admin' || role == 'operator';

  Uri _uri(String path) =>
      Uri.parse('${baseUrl.replaceAll(RegExp(r'/+$'), '')}/api/v1$path');

  Future<bool> restoreSession() async {
    final prefs = await SharedPreferences.getInstance();
    accessToken = prefs.getString(_accessKey);
    refreshToken = prefs.getString(_refreshKey);
    if (accessToken == null || refreshToken == null) return false;
    try {
      final profile = await request('GET', '/auth/me');
      if (profile is Map<String, dynamic>) {
        currentUser = profile;
      } else {
        await request('GET', '/devices');
      }
      return true;
    } catch (_) {
      await clearSession();
      return false;
    }
  }

  Future<dynamic> request(
    String method,
    String path, [
    Map<String, dynamic>? body,
    bool retry = true,
  ]) async {
    final headers = {
      'Content-Type': 'application/json',
      if (accessToken != null) 'Authorization': 'Bearer $accessToken',
    };
    final req = http.Request(method, _uri(path))..headers.addAll(headers);
    if (body != null) req.body = jsonEncode(body);
    final res = await req.send().timeout(const Duration(seconds: 15));
    final text = await res.stream.bytesToString();
    if (res.statusCode == 401 &&
        retry &&
        refreshToken != null &&
        path != '/auth/refresh') {
      try {
        final data = await request('POST', '/auth/refresh', {
          'refresh_token': refreshToken,
        }, false);
        accessToken = data['access_token'] as String;
        refreshToken = data['refresh_token'] as String;
        if (data['user'] is Map<String, dynamic>) {
          currentUser = Map<String, dynamic>.from(data['user'] as Map);
        }
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString(_accessKey, accessToken!);
        await prefs.setString(_refreshKey, refreshToken!);
        return request(method, path, body, false);
      } catch (_) {
        await clearSession();
      }
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      String message = 'HTTP ${res.statusCode}';
      try {
        final parsed = jsonDecode(text);
        if (parsed is Map && parsed['error'] != null) {
          message = '${parsed['error']}';
        } else if (text.isNotEmpty) {
          message = text;
        }
      } catch (_) {
        if (text.isNotEmpty) message = text;
      }
      throw Exception(message);
    }
    return text.isEmpty ? null : jsonDecode(text);
  }

  Future<Uint8List> getBytes(String path, {bool retry = true}) async {
    final res = await http
        .get(
          _uri(path),
          headers: {
            if (accessToken != null) 'Authorization': 'Bearer $accessToken',
          },
        )
        .timeout(const Duration(seconds: 12));
    if (res.statusCode == 401 && retry && refreshToken != null) {
      await request('GET', '/auth/me');
      return getBytes(path, retry: false);
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw Exception('Gagal memuat media (${res.statusCode})');
    }
    return res.bodyBytes;
  }

  /// Wait until MediaMTX on-demand HLS playlist responds 200 with #EXTM3U.
  Future<void> waitForHlsReady(
    Uri url, {
    Duration timeout = const Duration(seconds: 12),
  }) async {
    final deadline = DateTime.now().add(timeout);
    var refreshed = false;
    while (DateTime.now().isBefore(deadline)) {
      try {
        final res = await http
            .get(
              url,
              headers: {
                if (accessToken != null) 'Authorization': 'Bearer $accessToken',
              },
            )
            .timeout(const Duration(seconds: 6));
        if (res.statusCode == 200 && res.body.contains('#EXTM3U')) {
          return;
        }
        if (res.statusCode == 401 && !refreshed && refreshToken != null) {
          refreshed = true;
          await request('GET', '/auth/me');
          continue;
        }
        if (res.statusCode != 400 &&
            res.statusCode != 404 &&
            res.statusCode != 502 &&
            res.statusCode != 503) {
          throw Exception('Stream HLS error (${res.statusCode})');
        }
      } catch (e) {
        if (DateTime.now().isAfter(deadline)) rethrow;
      }
      await Future.delayed(const Duration(milliseconds: 250));
    }
  }

  Future<void> clearSession() async {
    final rt = refreshToken;
    final at = accessToken;
    accessToken = null;
    refreshToken = null;
    currentUser = null;
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_accessKey);
    await prefs.remove(_refreshKey);
    if (rt != null && at != null) {
      try {
        await http
            .post(
              _uri('/auth/logout'),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $at',
              },
              body: jsonEncode({'refresh_token': rt}),
            )
            .timeout(const Duration(seconds: 5));
      } catch (_) {}
    }
  }

  Future<void> login(String username, String password) async {
    final data = await request('POST', '/auth/login', {
      'username': username,
      'password': password,
    });
    accessToken = data['access_token'] as String;
    refreshToken = data['refresh_token'] as String;
    if (data['user'] is Map<String, dynamic>) {
      currentUser = Map<String, dynamic>.from(data['user'] as Map);
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_accessKey, accessToken!);
    await prefs.setString(_refreshKey, refreshToken!);
  }

  Future<List<Map<String, dynamic>>> devices() async =>
      List<Map<String, dynamic>>.from(await request('GET', '/devices'));
}

class ServerConfig {
  static const channel = MethodChannel('cctvhub/config');
  static Future<String> load() async {
    try {
      return (await channel.invokeMethod<String>('serverUrl')) ?? '';
    } on MissingPluginException {
      return '';
    }
  }
}

class DeviceStore extends ChangeNotifier {
  DeviceStore(this.api);
  final CctvApi api;
  List<Map<String, dynamic>> items = [];
  bool loading = false;
  String? error;
  Future<void> load() async {
    loading = true;
    error = null;
    notifyListeners();
    try {
      final devices = await api.devices();
      final visibleCounts = <String, int>{};
      try {
        final channels = List<Map<String, dynamic>>.from(
          await api.request('GET', '/streams/channels'),
        );
        for (final channel in channels) {
          final deviceId = '${channel['device_id'] ?? ''}';
          visibleCounts[deviceId] = (visibleCounts[deviceId] ?? 0) + 1;
        }
      } catch (_) {
        // Keep permitted DVR/NVR visible when channel summary request fails.
      }
      items = devices.map((device) {
        final copy = Map<String, dynamic>.from(device);
        final deviceId = '${copy['id'] ?? ''}';
        copy['channel_count'] = visibleCounts[deviceId] ?? copy['channel_count'] ?? 0;
        return copy;
      }).toList();
    } catch (e) {
      error = e.toString().replaceFirst('Exception: ', '');
    } finally {
      loading = false;
      notifyListeners();
    }
  }
}
