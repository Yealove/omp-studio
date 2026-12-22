import type {
  ResidentProcessReadModel,
  ResidentReleaseInput,
  ResidentReleaseResult,
} from "@omp-studio/client-contract";

/** Management reads/writes must never be proxied through remote or Web hosts. */
export function isLocalResidentManagement(name: string): boolean {
  return name === "residents.inspect" || name === "residents.release" ||
    name === "residents.cleanup.get" || name === "residents.cleanup.set";
}

/** The narrow Host surface the automatic policy needs. */
export interface ResidentCleanupHostPort {
  inspect(): Promise<ResidentProcessReadModel>;
  release(input: ResidentReleaseInput): Promise<ResidentReleaseResult>;
}
