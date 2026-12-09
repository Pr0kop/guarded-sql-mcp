export const TENANTS = [
  { id: 1, role: 'agent_7f3a', name: 'Stowarzyszenie Miłośników Kolei Nadwiślańskiej', memberCount: 1000, eventCount: 40, feeBase: 120, homeCity: 'Warszawa' },
  { id: 2, role: 'agent_c21e', name: 'Klub Turystyczny Wędrowiec', memberCount: 650, eventCount: 25, feeBase: 80, homeCity: 'Kraków' },
  { id: 3, role: 'agent_9b4d', name: 'Towarzystwo Przyjaciół Ogrodów Śląskich', memberCount: 350, eventCount: 15, feeBase: 60, homeCity: 'Katowice' },
] as const;

export type AgentRole = (typeof TENANTS)[number]['role'];
