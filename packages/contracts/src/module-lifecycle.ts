/** Host protocol marker. Required by modules that report an unconfirmed
 * registration cleanup before they can return their normal disposer. */
export const MODULE_REGISTRATION_CLEANUP_FAILURE = 'MODULE_RUNTIME_CLEANUP_UNCONFIRMED' as const;
