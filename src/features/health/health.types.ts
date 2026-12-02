export type DependencyStatus = 'up' | 'down';

export interface DependencyCheck {
  status: DependencyStatus;
  latencyMs: number;
}

export interface ReadinessReport {
  status: 'ok' | 'unavailable';
  checks: {
    database: DependencyCheck;
    redis: DependencyCheck;
  };
}
