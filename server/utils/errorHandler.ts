import { AxiosError } from "axios";

// Request fields that help debugging without identifying the player.
// Never add interactiveNonce (a credential), displayName, username, profileId or identityId.
const LOGGED_REQUEST_FIELDS = ["urlSlug", "assetId", "uniqueName", "sceneDropId", "isKeyAsset"];

const pickLoggedFields = (req: any) => {
  const fields: Record<string, unknown> = {};
  for (const source of [req?.query, req?.body]) {
    if (!source || typeof source !== "object") continue;
    for (const key of LOGGED_REQUEST_FIELDS) {
      if (source[key] !== undefined && fields[key] === undefined) fields[key] = source[key];
    }
  }
  return fields;
};

// Status and API message only. SDK and Axios errors also carry the response body (whole HTML pages
// from CloudFront), request config and stacks, which turn one failure into many log lines.
export const describeError = (error: any) => {
  if (typeof error === "string") return { message: error };
  const original = error?.originalError || error;
  const status = original?.status || original?.response?.status;
  const message = original?.response?.data?.errors?.[0]?.message || original?.message || error?.message;
  return {
    status,
    message: String(message ?? error).slice(0, 300),
    sdkMethod: original?.sdkMethod,
  };
};

export const errorHandler = ({
  error,
  functionName,
  message,
  req,
  res,
}: {
  error: AxiosError | Error | any;
  functionName: string;
  message: string;
  req?: any;
  res?: any;
}) => {
  try {
    if (process.env.NODE_ENV === "development") console.log("Error:", error);
    else if (typeof error === "string") {
      // Controllers and getCredentials throw plain strings for requests they reject on purpose
      // (missing credentials, invalid input). Not an app failure: one info line, no "error" text.
      console.info(JSON.stringify({ level: "info", event: "rejected", functionName, reason: error }));
    } else {
      console.error(
        JSON.stringify({
          errorContext: { message, functionName },
          requestContext: { requestId: req?.id, ...pickLoggedFields(req) },
          error: describeError(error),
        }),
      );
    }

    if (res && !res.headersSent) return res.status(error.status || 500).send({ error, message, success: false });
    return { error };
  } catch (e) {
    console.error("❌ Error printing the logs", e);
    if (res && !res.headersSent) return res.status(500).send({ error: e, message, success: false });
    return { error: e };
  }
};
