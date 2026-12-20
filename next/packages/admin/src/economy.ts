/** 投稿扣款/退款能力；由经济包注入，投稿服务只依赖契约。 */
export interface SubmissionEconomy {
  charge(userId: string, amount: number, reason: string, now: Date): Promise<unknown>;
  refund(userId: string, amount: number, reason: string, now: Date): Promise<unknown>;
}
