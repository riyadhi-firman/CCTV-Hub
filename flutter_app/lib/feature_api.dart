import 'dart:typed_data';
import 'api.dart';

extension FeatureApi on CctvApi {
  Future<Map<String, dynamic>> me() async {
    final data = Map<String, dynamic>.from(await request('GET', '/auth/me'));
    currentUser = data;
    return data;
  }

  Future<Map<String, dynamic>> publicSettings() async =>
      Map<String, dynamic>.from(await request('GET', '/settings/public'));

  Future<List<Map<String, dynamic>>> channels() async =>
      List<Map<String, dynamic>>.from(
        await request('GET', '/streams/channels'),
      );

  Future<List<Map<String, dynamic>>> deviceChannels(String deviceId) async =>
      List<Map<String, dynamic>>.from(
        await request('GET', '/devices/$deviceId/channels'),
      );

  Future<Uint8List> snapshotBytes(String deviceId, int channelNumber) =>
      getBytes('/devices/$deviceId/channels/$channelNumber/snapshot');

  Future<Map<String, dynamic>> startStream(
    String channelId, {
    String quality = 'main',
  }) async => Map<String, dynamic>.from(
    await request('POST', '/streams/start', {
      'channel_id': channelId,
      'quality': quality,
      // Android Media3 ExoPlayer decodes HEVC in hardware; skip CPU ffmpeg transcode.
      'browser_supports_h265': true,
    }),
  );

  Future<Map<String, dynamic>> searchPlayback(
    String channelId,
    DateTime from,
    DateTime to,
  ) async => Map<String, dynamic>.from(
    await request('POST', '/playback/search', {
      'channel_id': channelId,
      'from': from.toUtc().toIso8601String(),
      'to': to.toUtc().toIso8601String(),
    }),
  );

  Future<Map<String, dynamic>> startPlayback(
    String channelId,
    DateTime from,
    DateTime to, {
    double speed = 1.0,
  }) async => Map<String, dynamic>.from(
    await request('POST', '/playback/start', {
      'channel_id': channelId,
      'seek_time': from.toUtc().toIso8601String(),
      'end_time': to.toUtc().toIso8601String(),
      'speed': speed,
      'browser_supports_h265': false,
    }),
  );

  Future<Map<String, dynamic>> ptzControl(
    String channelId,
    String command, {
    double speed = 0.5,
  }) async => Map<String, dynamic>.from(
    await request('POST', '/ptz/control', {
      'channel_id': channelId,
      'command': command,
      'speed': speed,
    }),
  );

  Future<List<Map<String, dynamic>>> events({bool? acknowledged}) async {
    final suffix = acknowledged == null ? '' : '&acknowledged=$acknowledged';
    return List<Map<String, dynamic>>.from(
      await request('GET', '/events?limit=100$suffix'),
    );
  }

  Future<Map<String, dynamic>> checkNow() async =>
      Map<String, dynamic>.from(await request('POST', '/monitor/check-now'));

  Future<Map<String, dynamic>> ackEvent(String id) async =>
      Map<String, dynamic>.from(await request('POST', '/events/$id/ack'));
}
