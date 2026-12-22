export type AppPermission =
  | 'INVESTMENTS'
  | 'BILLS_CONTROL'
  | 'BUDGET'
  | 'ADMIN'
  | 'CONCURSOS'
  | 'PROMOTIONS';

export interface AdminIdentity {
  id: string;
  username: string;
  permissions: AppPermission[];
}

export interface AuthResponse {
  admin: AdminIdentity;
}
