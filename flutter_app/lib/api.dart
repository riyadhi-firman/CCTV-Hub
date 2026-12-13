import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

class CctvApi {
  CctvApi(this.baseUrl);
  CctvApi.defaultServer() : baseUrl = const String.fromEnvironment('CCTV_HUB_SERVER_URL', defaultValue: 'http://103.142.194.81:3000');
  final String baseUrl;
  String? accessToken;
  String? refreshToken;
  Uri _uri(String path) => Uri.parse('${baseUrl.replaceAll(RegExp(r'/+$'), '')}/api/v1$path');
  Future<dynamic> request(String method, String path, [Map<String, dynamic>? body]) async {
    final headers = {'Content-Type': 'application/json', if (accessToken != null) 'Authorization': 'Bearer $accessToken'};
    final req = http.Request(method, _uri(path))..headers.addAll(headers);
    if (body != null) req.body = jsonEncode(body);
    final res = await req.send().timeout(const Duration(seconds: 15));
    final text = await res.stream.bytesToString();
    if (res.statusCode < 200 || res.statusCode >= 300) throw Exception('HTTP ${res.statusCode}: $text');
    return text.isEmpty ? null : jsonDecode(text);
  }
  Future<void> login(String username, String password) async {
    final data = await request('POST', '/auth/login', {'username': username, 'password': password});
    accessToken = data['access_token'] as String;
    refreshToken = data['refresh_token'] as String;
  }
  Future<List<Map<String, dynamic>>> devices() async => List<Map<String, dynamic>>.from(await request('GET', '/devices'));
}

class ServerConfig {
  static const channel = MethodChannel('cctvhub/config');
  static Future<String> load() async {
    try { return (await channel.invokeMethod<String>('serverUrl')) ?? ''; } on MissingPluginException { return ''; }
  }
}

class DeviceStore extends ChangeNotifier {
  DeviceStore(this.api);
  final CctvApi api;
  List<Map<String, dynamic>> items = [];
  bool loading = false;
  String? error;
  Future<void> load() async { loading = true; error = null; notifyListeners(); try { items = await api.devices(); } catch (e) { error = e.toString(); } finally { loading = false; notifyListeners(); } }
}
