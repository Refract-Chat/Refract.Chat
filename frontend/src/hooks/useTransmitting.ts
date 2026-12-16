import { useEffect, useMemo, useRef, useState } from "react";
import { useTracks } from "@livekit/components-react";
import { Track } from "livekit-client";

import { currentVoiceAudioContext, useLocalGate } from "../lib/micPipeline";
import { addModuleOnce } from "../lib/micProcessor";
// kept a file of its own: a worklet inlined as a data: url is refused by the page's script policy
import meterWorkletUrl from "../lib/transmitMeter.worklet.js?url&no-inline";

interface Meter {
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  node: AudioWorkletNode;
}

/**
 * Who is transmitting audio right now, by livekit identity: what the speaking
 * ring shows.
 *
 * You are transmitting while your microphone gate is open, which the chain
 * reports exactly. Everyone else is transmitting while their audio is arriving
 * with something in it: a shut gate sends true silence, so this lights them
 * for the time you actually hear them rather than whenever the server's
 * loudness estimate crosses a line. An open mic with no chain is judged the
 * same way as everyone else.
 *
 * Each remote track is listened to by a small worklet on the audio thread
 * (lib/transmitMeter.worklet.js) that speaks up only when it starts or stops
 * hearing them, so nothing here runs on a timer.
 */
export function useTransmitting(localIdentity: string | undefined): Record<string, boolean> {
  const tracks = useTracks([Track.Source.Microphone], { onlySubscribed: true });
  const localGate = useLocalGate();
  const [heard, setHeard] = useState<Record<string, boolean>>({});
  const meters = useRef(new Map<string, Meter>());

  // held by the call for as long as the room is up
  const context = currentVoiceAudioContext();

  useEffect(() => {
    if (!context) return;
    let current = true;
    const held = meters.current;

    const drop = (identity: string) => {
      const meter = held.get(identity);
      if (!meter) return;
      meter.node.port.postMessage({ type: "destroy" });
      meter.node.port.onmessage = null;
      meter.source.disconnect();
      meter.node.disconnect();
      held.delete(identity);
      setHeard((previous) => {
        if (!(identity in previous)) return previous;
        const { [identity]: _gone, ...rest } = previous;
        return rest;
      });
    };

    const live = new Map<string, MediaStreamTrack>();
    for (const reference of tracks) {
      const track = reference.publication?.track?.mediaStreamTrack;
      if (track && track.readyState !== "ended") live.set(reference.participant.identity, track);
    }
    // a device switch or a new publication brings a new underlying track
    for (const [identity, meter] of held) if (live.get(identity) !== meter.track) drop(identity);

    const missing = [...live].filter(([identity]) => !held.has(identity));
    if (missing.length > 0) {
      addModuleOnce(context, meterWorkletUrl).then(
        () => {
          if (!current) return;
          for (const [identity, track] of missing) {
            if (held.has(identity)) continue;
            const source = context.createMediaStreamSource(new MediaStream([track]));
            const node = new AudioWorkletNode(context, "transmit-meter", { numberOfInputs: 1, numberOfOutputs: 0 });
            node.port.onmessage = ({ data }) => {
              if (data?.type !== "heard") return;
              setHeard((previous) =>
                previous[identity] === data.on ? previous : { ...previous, [identity]: data.on === true },
              );
            };
            source.connect(node);
            held.set(identity, { track, source, node });
          }
        },
        (error) => console.debug("couldn't load the speaking meter", error),
      );
    }

    return () => {
      current = false;
    };
  }, [context, tracks]);

  // the call ended: every meter goes with it
  useEffect(() => {
    const held = meters.current;
    return () => {
      for (const meter of held.values()) {
        meter.node.port.postMessage({ type: "destroy" });
        meter.source.disconnect();
        meter.node.disconnect();
      }
      held.clear();
    };
  }, [context]);

  return useMemo(() => {
    if (!localIdentity || localGate === null) return heard;
    return { ...heard, [localIdentity]: localGate };
  }, [heard, localGate, localIdentity]);
}
