/** A mistake in the request. Its message is written for the person who made it. */
export class BadRequestError extends Error {}
/** What the request names does not exist, or belongs to someone else. */
export class NotFoundError extends Error {}
/** A server we depend on (mail, calendar) refused or did not answer. */
export class UpstreamError extends Error {}
