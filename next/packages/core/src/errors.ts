/**
 * 用户能看懂、可以原样展示的业务失败（余额不足、冷却中、次数用完、无权限）。
 * 服务层抛它，界面层原样显示文案；其它异常一律视为程序错误，只给通用提示。
 */
export class UserError extends Error {
  override name = "UserError";
}
