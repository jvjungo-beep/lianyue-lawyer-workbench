/**
 * 法院文书「暂未归档」暂存目录设置。
 *
 * 该目录在首次初始化台账时询问，之后可在设置页修改；法院短信下载的 PDF
 * 在律师确认归档前暂存于此。默认落在案卷根目录下的隐藏目录
 * `.intake_staging/暂未归档`，避免被案件扫描识别。
 */
export interface CourtIntakeSettings {
  /** 当前生效的暂存目录绝对路径。 */
  unarchivedFolderPath: string;
  /** 是否由用户在初始设置或设置页明确选择；false 表示仍使用默认路径。 */
  unarchivedFolderConfigured: boolean;
}
