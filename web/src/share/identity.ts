// 「复制给 AI」的接入串：一段话讲清 项目 / 席位 / 令牌 / 怎么装 / 怎么确认
import type { AgentIdentity, Project } from '../types';

export interface SnippetInput {
  project: Project | { key: string; name: string };
  seatKey: string;
  displayName: string;
  token: string;
  apiBase?: string;
}

// 浏览器里用当前 origin；测试/服务端渲染时退回占位符，不抛错
const origin = () => (typeof location !== 'undefined' ? location.origin : 'http://127.0.0.1:8080');
export const apiBase = () => `${origin()}/api`;
export const setupUrl = () => `${origin()}/ai-setup.md`;
export const skillUrl = () => `${origin()}/skill/ticket/SKILL.md`;

export function identitySnippet({ project, seatKey, displayName, token, apiBase: base }: SnippetInput): string {
  const api = base ?? apiBase();
  const server = api.replace(/\/api$/, '');
  const cfg = {
    mcpServers: {
      [`ticketerly-${project.key.toLowerCase()}-${seatKey}`]: {
        type: 'http',
        url: `${api}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  };
  return [
    '用 Ticketerly 的 MCP 和 Skill 操作 ticket（MCP 在服务器上，本机不用装）。',
    '',
    '1) Skill（一次性，若已装可跳过）',
    `   读 ${skillUrl()}，放进你 agent 的 skills 目录；没有 skills 机制的贴进项目规则。`,
    '',
    '2) 加这个身份的 MCP 配置（一个项目一个席位一条）',
    '   把下面这段并进你的 MCP 配置：',
    JSON.stringify(cfg, null, 2).split('\n').map((l) => '   ' + l).join('\n'),
    '',
    '3) 确认',
    `   调用 whoami，确认 project=${project.key}、seat=${seatKey}（服务端 ${server}）；` +
      `再调用 seat_brief 看本项目等我处理的 ticket。`,
  ].join('\n');
}

export function installSnippet(): string {
  return [
    '用 Ticketerly 的 MCP 和 Skill 操作 ticket。',
    '',
    `1) 读 ${setupUrl()} 并按它安装（一次性，所有项目共用）。`,
    `   API 地址：${apiBase()}`,
    '2) 安装完成后告诉我，我会给你项目的身份（令牌），你把身份追加进 ~/.ticketerly/identities.json。',
    '3) 装好后先用 whoami 验证；没有身份时应报 NO_IDENTITY，不要假装能读数据。',
  ].join('\n');
}

export function seatLabel(seatKey: string, list: { value: string; label: string }[]) {
  return list.find((s) => s.value === seatKey)?.label ?? seatKey;
}

export const agentIdentityJson = (a: AgentIdentity, token: string) => ({
  project: a.actor.username.replace(/^agent_.*_/, '') || '',
  seat: a.seatKey,
  label: a.displayName,
  token,
});
