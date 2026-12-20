import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

// Match the relaxed Vitest testTimeout for the resource-constrained production test container.
// Testing Library defaults asyncUtilTimeout to 1000ms, which can flake on heavy ByRole queries.
configure({ asyncUtilTimeout: 10_000 });

