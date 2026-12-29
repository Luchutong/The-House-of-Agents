export type HostedAppChannel = "latest" | "nightly";

export function configuredHostedAppUrl(): string {
  return window.location.origin;
}

export function isHostedStaticApp(): boolean {
  return false;
}

export function hasHostedPairingRequest(): boolean {
  return false;
}

export function readHostedPairingRequest(): null {
  return null;
}

export function buildHostedPairingUrl(input: { readonly host: string; readonly token: string }): string {
  const url = new URL("/", window.location.origin);
  url.searchParams.set("host", input.host);
  url.searchParams.set("token", input.token);
  return url.toString();
}

export function buildHostedChannelSelectionUrl(channel: HostedAppChannel): string {
  const url = new URL("/", window.location.origin);
  url.searchParams.set("channel", channel);
  return url.toString();
}
