// 唯一入口：mock / real 由构建期环境变量决定，页面只 import 这里的 api
import { httpApi } from './http';
import { mockApi, resetMockData } from './mock';

export const API_MODE = (import.meta.env.VITE_API_MODE as string | undefined) === 'real' ? 'real' : 'mock';

export const api = API_MODE === 'real' ? httpApi : mockApi;

export { resetMockData };
