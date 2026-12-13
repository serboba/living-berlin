export interface Env {
  ASSETS: Fetcher;
  HUB: DurableObjectNamespace;
  /** Optional regex of connector ids to switch off */
  DISABLE_CONNECTORS?: string;
  /** Build time of the deployed transit index (ms epoch), set by the deploy workflow */
  TRANSIT_BUILT?: string;
  ADSB_LOL_API_KEY?: string;
}
