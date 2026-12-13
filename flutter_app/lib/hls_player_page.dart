import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';
import 'api.dart';

class HlsPlayerPage extends StatefulWidget {
  const HlsPlayerPage({
    super.key,
    required this.api,
    required this.title,
    required this.url,
    this.fullscreen = false,
  });
  final CctvApi api;
  final String title;
  final String url;
  final bool fullscreen;
  @override
  State<HlsPlayerPage> createState() => _HlsPlayerPageState();
}

class _HlsPlayerPageState extends State<HlsPlayerPage> {
  late final VideoPlayerController controller;
  @override
  void initState() {
    super.initState();
    final raw = Uri.parse(widget.url);
    final resolved = raw.hasScheme
        ? raw
        : Uri.parse(
            '${widget.api.baseUrl.replaceAll(RegExp(r'/+$'), '')}${widget.url}',
          );
    controller =
        VideoPlayerController.networkUrl(
            resolved,
            httpHeaders: {
              if (widget.api.accessToken != null)
                'Authorization': 'Bearer ${widget.api.accessToken}',
            },
          )
          ..initialize().then((_) {
            if (mounted) {
              setState(() {});
              controller.play();
            }
          });
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: widget.fullscreen ? null : AppBar(title: Text(widget.title)),
    body: Center(
      child: controller.value.isInitialized
          ? AspectRatio(
              aspectRatio: controller.value.aspectRatio,
              child: VideoPlayer(controller),
            )
          : controller.value.hasError
          ? Text('Gagal memuat video: ${controller.value.errorDescription}')
          : const CircularProgressIndicator(),
    ),
  );
}
