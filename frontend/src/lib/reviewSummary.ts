import type { Comment } from '../types';

/** 提交弹层里的总结与整体意见共用评论存储；这个 id 标记总结本身。 */
export const REVIEW_SUMMARY_ID = 'review-summary';

export function isReviewSummary(comment: Pick<Comment, 'id'>): boolean {
  return comment.id === REVIEW_SUMMARY_ID;
}

export function reviewSummaryOf(comments: Comment[]): Comment | undefined {
  return comments.find(isReviewSummary);
}
