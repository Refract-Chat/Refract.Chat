# Playback smoke fixture

`playback.webm` is a synthetic 0.3-second red frame and 440 Hz tone, encoded as VP9 and Opus. The Docker FFmpeg build converts it to H.264/AAC MP4 and checks both output codecs. This catches missing codecs, muxers and audio conversion filters in the deployed minimal binary.

Regenerate it with a full FFmpeg installation:

```sh
ffmpeg -hide_banner -nostdin -loglevel error -f lavfi -i 'color=c=red:s=32x32:r=10:d=0.3' -f lavfi -i 'sine=frequency=440:duration=0.3' -c:v libvpx-vp9 -c:a libopus -shortest -f webm -y docker/fixtures/playback.webm
```
