// The server's address as every request and message uses it. Apart from config.ts, which works it
// out from the environment and the config file, so code that runs where there are neither (a
// browser) names a server the same way.

export const DEFAULT_API_URL = "https://briefingroom.dev";

// The one variable that configures a cloud environment: the credential alone.
export const TOKEN_VARIABLE = "BRIEFING_TOKEN";

/** The server's address, and how messages name it: never by its value, which may hold a secret. */
export interface ApiAddress {
  url: string;
  name: string;
  // Read from the config file, not BRIEFING_API_URL: a fix is to pair again as well as to set the variable.
  savedInFile?: boolean;
}
