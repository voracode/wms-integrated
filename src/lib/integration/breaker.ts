/**
 * The reason text the circuit breaker writes when it switches an endpoint off. The screens recognise a tripped breaker
 * (as opposed to an administrator switching the endpoint off) by this prefix, so there is exactly one definition.
 */
export const BREAKER_REASON_PREFIX = "Switched off after ";

export const isBreakerReason = (reason: string | null | undefined): boolean => !!reason && reason.startsWith(BREAKER_REASON_PREFIX);
