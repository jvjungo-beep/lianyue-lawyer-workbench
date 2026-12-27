import React from 'react';
import type { PersonalLogAudienceChoice } from '../logPersonalV2';

export interface LogAudiencePickerProps {
  value: PersonalLogAudienceChoice;
  onChange: (next: PersonalLogAudienceChoice) => void;
  /** 已登记的本人设备数（仅用于“仅我 · 跨设备”说明）。 */
  deviceCount?: number;
  /** V2 新日志默认不对客；勾选可对客需要服务端 mark_client 权限确认。 */
  clientVisible?: boolean;
  onClientVisibleChange?: (next: boolean) => void;
  personalAvailable?: boolean;
  teamAvailable?: boolean;
  channelAvailable?: boolean;
  disabled?: boolean;
}

const LABELS: Record<PersonalLogAudienceChoice, string> = {
  local_only: '仅此电脑（本机私有，不上传）',
  personal: '仅我 · 两台设备（个人空间，中央加密保存）',
  team: '团队互读（稳定团队，首版暂未开放）',
  channel: '指定协作组（临时外协，首版暂未开放）'
};

export function audienceSummary(choice: PersonalLogAudienceChoice, deviceCount?: number): string {
  if (choice === 'personal') {
    return `仅我 · 两台设备${deviceCount && deviceCount > 0 ? `（已登记 ${deviceCount} 台）` : ''}；断网可读上限 8 小时`;
  }
  if (choice === 'team') return '团队正式成员双向互读（尚未开放）';
  if (choice === 'channel') return '仅被逐条指定并批准的协作者（尚未开放）';
  return '仅此电脑；不上传、不进入中央同步';
}

/**
 * 读者范围与对客许可分开选择：新日志默认不对客，必须经有 mark_client 权限者逐条确认后才标可对客。
 * 团队/协作组入口默认关闭，不能通过前端选择绕过服务端开关。
 */
export function LogAudiencePicker({
  value,
  onChange,
  deviceCount,
  clientVisible = false,
  onClientVisibleChange,
  personalAvailable = true,
  teamAvailable = false,
  channelAvailable = false,
  disabled = false
}: LogAudiencePickerProps) {
  const optionDisabled = (choice: PersonalLogAudienceChoice): boolean => {
    if (disabled) return true;
    if (choice === 'personal') return !personalAvailable;
    if (choice === 'team') return !teamAvailable;
    if (choice === 'channel') return !channelAvailable;
    return false;
  };
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 space-y-1.5" data-testid="log-audience-picker">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
        <span className="font-medium text-slate-700">保存位置 / 谁能看：</span>
        {(Object.keys(LABELS) as PersonalLogAudienceChoice[]).map((choice) => (
          <label key={choice} className={`inline-flex items-center gap-1 ${optionDisabled(choice) ? 'text-slate-400' : 'cursor-pointer'}`}>
            <input
              type="radio"
              name="log-audience"
              value={choice}
              checked={value === choice}
              disabled={optionDisabled(choice)}
              onChange={() => onChange(choice)}
            />
            <span>{LABELS[choice]}</span>
          </label>
        ))}
      </div>
      <p className="text-[11px] text-slate-500">当前读者：{audienceSummary(value, deviceCount)}</p>
      <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={clientVisible === true}
          disabled={disabled || !onClientVisibleChange}
          onChange={(event) => onClientVisibleChange?.(event.target.checked)}
        />
        <span>可对客（默认不对客；需逐条核对内容并确认后才允许进入客户版导出）</span>
      </label>
      {!teamAvailable && <p className="text-[10.5px] text-slate-400">团队互读与指定协作组默认关闭；需服务端按工作区灰度开启并完成验收。</p>}
    </div>
  );
}
