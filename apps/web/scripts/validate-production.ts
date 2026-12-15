import { ProductionConfigurationError, validateProductionEnvironment } from "../lib/production-config";
import { log } from "../lib/log";

try {
  const { warnings } = validateProductionEnvironment();
  for (const warning of warnings) {
    log("warn", "configuration.warning", { message: warning });
  }
} catch (error) {
  if (!(error instanceof ProductionConfigurationError)) throw error;
  log("error", "configuration.invalid", { message: "Invalid production configuration", issues: error.issues });
  process.exitCode = 1;
}
