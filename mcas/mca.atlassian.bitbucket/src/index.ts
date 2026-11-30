#!/usr/bin/env bun

/**
 * Bitbucket MCA v1.0.0 — a GitHub-shaped app on the Bitbucket Cloud REST API 2.0.
 *
 * Auth: Bitbucket's own OAuth consumer flow (bitbucket.org/site/oauth2/*), Bearer
 * token straight against https://api.bitbucket.org/2.0 — no Atlassian cloudId.
 * The "site" is the workspace slug. See README for the github-tool → bitbucket-tool
 * mapping, what Bitbucket has no equivalent for, and why the local git tools are
 * not part of this app.
 */

import { McaServer } from '@teros/mca-sdk';
import {
  healthCheck,
  listRepos,
  getRepo,
  createRepo,
  searchRepos,
  listPulls,
  getPull,
  createPull,
  mergePull,
  listPrFiles,
  listPrCommits,
  listPrReviewComments,
  requestReviewers,
  createPrReview,
  listBranches,
  getBranch,
  createBranch,
  listCommits,
  getCommit,
  compareCommits,
  listPipelines,
  getPipeline,
  listPipelineSteps,
  getPipelineStepLog,
  triggerPipeline,
  stopPipeline,
  getFileContent,
  createOrUpdateFile,
  searchCode,
  getUser,
  getWorkspaceContext,
} from './tools/index.js';

const server = new McaServer({
  id: 'mca.atlassian.bitbucket',
  name: 'Bitbucket',
  version: '1.0.0',
});

server.tool('-health-check', healthCheck);
server.tool('list-repos', listRepos);
server.tool('get-repo', getRepo);
server.tool('create-repo', createRepo);
server.tool('search-repos', searchRepos);
server.tool('list-pulls', listPulls);
server.tool('get-pull', getPull);
server.tool('create-pull', createPull);
server.tool('merge-pull', mergePull);
server.tool('list-pr-files', listPrFiles);
server.tool('list-pr-commits', listPrCommits);
server.tool('list-pr-review-comments', listPrReviewComments);
server.tool('request-reviewers', requestReviewers);
server.tool('create-pr-review', createPrReview);
server.tool('list-branches', listBranches);
server.tool('get-branch', getBranch);
server.tool('create-branch', createBranch);
server.tool('list-commits', listCommits);
server.tool('get-commit', getCommit);
server.tool('compare-commits', compareCommits);
server.tool('list-pipelines', listPipelines);
server.tool('get-pipeline', getPipeline);
server.tool('list-pipeline-steps', listPipelineSteps);
server.tool('get-pipeline-step-log', getPipelineStepLog);
server.tool('trigger-pipeline', triggerPipeline);
server.tool('stop-pipeline', stopPipeline);
server.tool('get-file-content', getFileContent);
server.tool('create-or-update-file', createOrUpdateFile);
server.tool('search-code', searchCode);
server.tool('get-user', getUser);
server.tool('get-workspace-context', getWorkspaceContext);

server
  .start()
  .then(() => {
    console.error('Bitbucket MCA server running (v1.0.0 — REST 2.0)');
  })
  .catch((error) => {
    console.error('Failed to start Bitbucket MCA:', error);
    process.exit(1);
  });
