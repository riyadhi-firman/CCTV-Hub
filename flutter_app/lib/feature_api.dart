import 'api.dart';

extension FeatureApi on CctvApi {
  Future<List<Map<String, dynamic>>> channels() async =>
      List<Map<String, dynamic>>.from(
        await request('GET', '/streams/channels'),
      );
  Future<Map<String, dynamic>> startStream(
    String channelId, {
    String quality = 'main',
  }) async => Map<String, dynamic>.from(
    await request('POST', '/streams/start', {
      'channel_id': channelId,
      'quality': quality,
      'browser_supports_h265': false,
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
  Future<List<Map<String, dynamic>>> events() async =>
      List<Map<String, dynamic>>.from(
        await request('GET', '/events?limit=100'),
      );
  Future<Map<String, dynamic>> checkNow() async =>
      Map<String, dynamic>.from(await request('POST', '/monitor/check-now'));
  Future<Map<String, dynamic>> ackEvent(String id) async =>
      Map<String, dynamic>.from(await request('POST', '/events/$id/ack'));
}
