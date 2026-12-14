export interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  roleId: number;
  roleName: string;
  isSuperAdmin: boolean;
  dataScope: 'all' | 'own_department' | 'own_team';
  employeeId: number | null;
  scopeContractors: number[];
  scopeLocations: string[];
  scopeDepartments: number[];
  permissions: Set<string>;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionToken?: string;
    }
  }
}

export {};
