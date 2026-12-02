import { Credentials } from "../types/Credentials.js";

// Throws when the credentials are missing or belong to another app; the calling route's catch answers the request.
export const getCredentials = (query: any): Credentials => {
  const requiredFields = ["interactiveNonce", "interactivePublicKey", "urlSlug", "visitorId"];
  // Some Stride launches send the literal string "undefined" for urlSlug; no API call can succeed with it.
  const missingFields = requiredFields.filter((variable) => !query[variable] || query[variable] === "undefined");
  if (missingFields.length > 0) {
    throw `Missing required body parameters: ${missingFields.join(", ")}`;
  }

  if (process.env.INTERACTIVE_KEY !== query.interactivePublicKey) {
    throw "Provided public key does not match";
  }

  return {
    assetId: query.assetId as string,
    displayName: query.displayName as string,
    identityId: query.identityId as string,
    interactiveNonce: query.interactiveNonce as string,
    interactivePublicKey: query.interactivePublicKey as string,
    profileId: query.profileId as string,
    sceneDropId: query.sceneDropId as string,
    urlSlug: query.urlSlug as string,
    username: query.username as string,
    visitorId: Number(query.visitorId),
  };
};
