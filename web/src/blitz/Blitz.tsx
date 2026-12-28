import type { ReactNode } from "react";

interface Props { off: boolean; page: string; children: ReactNode }

export const BlitzProvider = ({ children }: Props) => <>{children}</>;
export const BlitzLauncher = () => null;
