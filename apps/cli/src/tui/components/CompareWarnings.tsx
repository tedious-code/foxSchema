import React from 'react';
import { Box, Text } from 'ink';

/** What the comparison could not read, so "no differences" is not taken as an answer. */
export function CompareWarnings({ warnings }: { warnings?: string[] }): React.JSX.Element | null {
  if (!warnings?.length) return null;
  return (
    <Box flexDirection="column" marginBottom={1}>
      {warnings.map((warning) => (
        <Text key={warning} color="yellow">
          ⚠ {warning}
        </Text>
      ))}
    </Box>
  );
}
