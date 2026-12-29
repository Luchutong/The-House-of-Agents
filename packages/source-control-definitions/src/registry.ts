import { makeSourceControlDefinitionRegistry } from "@t3tools/source-control-core/shared/definition";

export function canonicalizeGitCafePullRequestUrl(url: string): string {
  return url;
}

export const builtInSourceControlDefinitions = makeSourceControlDefinitionRegistry([]);
