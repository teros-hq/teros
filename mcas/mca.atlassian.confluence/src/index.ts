#!/usr/bin/env bun

/**
 * Confluence MCA v1.0.0
 *
 * Confluence Cloud integration through the Atlassian OAuth 2.0 (3LO) gateway
 * (https://api.atlassian.com/ex/confluence/{cloudId}/wiki/...): REST v2 first,
 * REST v1 only where v2 has no equivalent (CQL search, label add/remove,
 * attachment upload, current user / user lookup / user search). Every tool
 * description names the API generation it uses.
 */

import { McaServer } from '@teros/mca-sdk';
import {
  healthCheck,
  listSpaces,
  getSpace,
  getSpaceByKey,
  listSpacePages,
  listSpaceBlogposts,
  listPages,
  getPage,
  createPage,
  updatePage,
  deletePage,
  listPageChildren,
  listPageDescendants,
  listPageAncestors,
  listPageVersions,
  listBlogposts,
  getBlogpost,
  createBlogpost,
  updateBlogpost,
  deleteBlogpost,
  listPageFooterComments,
  listPageInlineComments,
  listBlogpostFooterComments,
  listBlogpostInlineComments,
  getFooterComment,
  getInlineComment,
  listFooterCommentReplies,
  listInlineCommentReplies,
  createFooterComment,
  createInlineComment,
  updateFooterComment,
  updateInlineComment,
  deleteFooterComment,
  deleteInlineComment,
  listPageLabels,
  listBlogpostLabels,
  addLabels,
  removeLabel,
  listAttachments,
  listPageAttachments,
  listBlogpostAttachments,
  getAttachment,
  uploadAttachment,
  deleteAttachment,
  searchContent,
  getCurrentUser,
  getUser,
  getUsersBulk,
  searchUsers,
} from './tools/index.js';

const server = new McaServer({
  id: 'mca.atlassian.confluence',
  name: 'Confluence',
  version: '1.0.0',
});

server.tool('-health-check', healthCheck);
server.tool('list-spaces', listSpaces);
server.tool('get-space', getSpace);
server.tool('get-space-by-key', getSpaceByKey);
server.tool('list-space-pages', listSpacePages);
server.tool('list-space-blogposts', listSpaceBlogposts);
server.tool('list-pages', listPages);
server.tool('get-page', getPage);
server.tool('create-page', createPage);
server.tool('update-page', updatePage);
server.tool('delete-page', deletePage);
server.tool('list-page-children', listPageChildren);
server.tool('list-page-descendants', listPageDescendants);
server.tool('list-page-ancestors', listPageAncestors);
server.tool('list-page-versions', listPageVersions);
server.tool('list-blogposts', listBlogposts);
server.tool('get-blogpost', getBlogpost);
server.tool('create-blogpost', createBlogpost);
server.tool('update-blogpost', updateBlogpost);
server.tool('delete-blogpost', deleteBlogpost);
server.tool('list-page-footer-comments', listPageFooterComments);
server.tool('list-page-inline-comments', listPageInlineComments);
server.tool('list-blogpost-footer-comments', listBlogpostFooterComments);
server.tool('list-blogpost-inline-comments', listBlogpostInlineComments);
server.tool('get-footer-comment', getFooterComment);
server.tool('get-inline-comment', getInlineComment);
server.tool('list-footer-comment-replies', listFooterCommentReplies);
server.tool('list-inline-comment-replies', listInlineCommentReplies);
server.tool('create-footer-comment', createFooterComment);
server.tool('create-inline-comment', createInlineComment);
server.tool('update-footer-comment', updateFooterComment);
server.tool('update-inline-comment', updateInlineComment);
server.tool('delete-footer-comment', deleteFooterComment);
server.tool('delete-inline-comment', deleteInlineComment);
server.tool('list-page-labels', listPageLabels);
server.tool('list-blogpost-labels', listBlogpostLabels);
server.tool('add-labels', addLabels);
server.tool('remove-label', removeLabel);
server.tool('list-attachments', listAttachments);
server.tool('list-page-attachments', listPageAttachments);
server.tool('list-blogpost-attachments', listBlogpostAttachments);
server.tool('get-attachment', getAttachment);
server.tool('upload-attachment', uploadAttachment);
server.tool('delete-attachment', deleteAttachment);
server.tool('search-content', searchContent);
server.tool('get-current-user', getCurrentUser);
server.tool('get-user', getUser);
server.tool('get-users-bulk', getUsersBulk);
server.tool('search-users', searchUsers);

server
  .start()
  .then(() => {
    console.error('Confluence MCA server running (v1.0.0 — REST v2 + v1 where v2 lacks the capability)');
  })
  .catch((error) => {
    console.error('Failed to start Confluence MCA:', error);
    process.exit(1);
  });
