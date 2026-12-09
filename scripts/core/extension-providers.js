/**
 * Extension provider registration -- shared between model-catalog and agent-bootstrap.
 */

export function registerExtensionProviders(resourceLoader, modelRegistry, logPrefix) {
  const extensionsResult = resourceLoader.getExtensions();
  if (extensionsResult.errors && extensionsResult.errors.length > 0) {
    console.warn(`${logPrefix} Extension loading errors (${extensionsResult.errors.length}):`, extensionsResult.errors.map(e => e.message || e).join('; '));
  }
  const registrations = extensionsResult.runtime?.pendingProviderRegistrations;
  if (!registrations || registrations.length === 0) {
    console.log(`${logPrefix} No extension provider registrations found`);
    return;
  }
  for (const { name, config } of registrations) {
    modelRegistry.registerProvider(name, config);
    console.log(`${logPrefix} Registered extension provider: ${name}`);
  }
}
