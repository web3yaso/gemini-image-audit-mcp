export function credentialValidation(manifestStore) {
  const activeResults = manifestStore.validation_results?.activeManifest ?? {};
  const issues = [...(activeResults.failure ?? []), ...(manifestStore.validation_status ?? [])];
  const state = manifestStore.validation_state;
  // The SDK can return Valid with signingCredential.untrusted: integrity is
  // valid, while the configured anchors do not establish the signer's identity.
  // Do not suppress other failures or override an explicit Invalid state.
  const trustOnly =
    state === 'Valid' &&
    issues.length > 0 &&
    issues.every((issue) => issue.code === 'signingCredential.untrusted');
  const invalid = state === 'Invalid' || (issues.length > 0 && !trustOnly);
  const signerTrusted =
    !invalid &&
    state === 'Trusted' &&
    (activeResults.success ?? []).some((r) => r.code === 'signingCredential.trusted');
  return { state, invalid, signerTrusted };
}
