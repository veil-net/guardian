import {
  Channel,
  ChannelCredentials,
  InterceptingCall,
  Metadata,
  connectivityState,
  type CallOptions,
  type ChannelOptions,
  type ClientUnaryCall,
  type Interceptor,
  type ServiceError,
} from '@grpc/grpc-js';

import { grpcTarget } from './anchor.config';

/**
 * What every gRPC connection to an `anchord` here shares: the signer's
 * (`AnchorClient`) and each admin node's (`AdminNodeClient`).
 */

/** A channel to one daemon's Unix socket. */
export function openChannel(socketPath: string): Channel {
  const options: ChannelOptions = {
    // There is no host here to name. Without this the authority is derived
    // from the target, which for a Unix socket is a path.
    'grpc.default_authority': 'anchord',

    /**
     * At or above the server's own minimum.
     *
     * anchord builds its server with no `KeepaliveEnforcementPolicy`, so
     * gRPC's defaults apply: a client pinging more often than every five
     * minutes, or pinging with no active stream, earns a `GOAWAY` of
     * `too_many_pings` and the channel is torn down. That looks exactly like
     * a daemon crash, and it only fires on a connection idle for minutes —
     * which is the hardest kind of bug to catch in a test.
     */
    'grpc.keepalive_time_ms': 330_000,
    'grpc.keepalive_timeout_ms': 10_000,
    'grpc.keepalive_permit_without_calls': 0,

    // A credential chain is a few kilobytes and a telemetry answer at most
    // 60 KiB. This is generous and bounded.
    'grpc.max_receive_message_length': 4 * 1024 * 1024,
  };

  return new Channel(
    grpcTarget(socketPath),
    ChannelCredentials.createInsecure(),
    options,
  );
}

/**
 * The options a stub is built with: the channel, and on every call the token of
 * the daemon it was opened for (`bearer`).
 *
 * **A fresh object per stub.** `Client`'s constructor reads
 * `options.interceptors` and then deletes the key from the object it was
 * handed, so a shared literal would authenticate the first stub built and
 * silently leave any later one without a token. And `interceptors` belongs on
 * the client, not the channel: `Channel` never looks at them, so putting them
 * beside the keepalive settings compiles, runs, and authenticates nothing.
 */
export function stubOptions(channel: Channel, token: string) {
  return { channelOverride: channel, interceptors: [bearer(token)] };
}

/**
 * Waits until the channel is connected, or throws after `timeoutMs`.
 *
 * Takes the channel as a getter: a daemon that restarts while this waits has
 * its channel rebuilt underneath, and the wait follows the new one rather than
 * watching one that has been closed.
 */
export async function waitForReady(
  channel: () => Channel,
  timeoutMs: number,
  socketPath: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const current = channel();
    const state = current.getConnectivityState(true);
    if (state === connectivityState.READY) return;

    await new Promise<void>((resolve) =>
      current.watchConnectivityState(
        state,
        Math.min(Date.now() + 500, deadline),
        () => resolve(),
      ),
    ).catch(() => undefined);
  }

  throw new Error(`The gRPC channel to ${socketPath} never became ready`);
}

/**
 * Promisifies one unary call and puts a deadline on it.
 *
 * The deadline is not optional. A daemon that is alive but wedged answers
 * nothing and closes nothing, and there is no other timeout anywhere between an
 * HTTP request and this socket — without one, a stuck call holds a request open
 * until the client gives up, which is a failure mode with no log line.
 *
 * The raw `ServiceError` is what rejects; callers decide whether it becomes an
 * HTTP error (`mapGrpcError`) or a recorded reason (`anchorReason`).
 */
export function unary<Res>(
  timeoutMs: number,
  invoke: (
    metadata: Metadata,
    options: Partial<CallOptions>,
    callback: (error: ServiceError | null, response: Res) => void,
  ) => ClientUnaryCall,
): Promise<Res> {
  return new Promise((resolve, reject) => {
    invoke(
      new Metadata(),
      { deadline: Date.now() + timeoutMs },
      (error, response) => {
        if (error) reject(error);
        else resolve(response);
      },
    );
  });
}

/**
 * Puts the bearer token on every call.
 *
 * The token is the one the channel was opened for. A spawn draws a new one, and
 * the stubs are rebuilt with every channel, at the daemon's `started$`, so each
 * channel presents its own daemon's token and no other. A call still made on
 * the channel of a daemon that has gone cannot act on the one that replaced it
 * at the same socket path before that one's `started$`: it is refused rather
 * than reaching a daemon whose admin node's anchor has not been started yet.
 */
const bearer =
  (token: string): Interceptor =>
  (options, nextCall) =>
    new InterceptingCall(nextCall(options), {
      start(metadata, listener, next) {
        metadata.set('authorization', `Bearer ${token}`);
        next(metadata, listener);
      },
    });
