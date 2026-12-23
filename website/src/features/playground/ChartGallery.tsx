import { Anchor, Box, Container, Group, Paper, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { Link, useNavigate } from 'react-router';

import { Chart } from '../../charts/Chart';
import { chartTypes } from '../../charts/form/ChartTypePicker';
import { examples, type Example } from '../../charts/samples/examples';
import { ColorSchemeSwitch } from './ColorSchemeSwitch';

/**
 * A public page with an example of every chart Glint draws, on made-up data.
 * It runs entirely in the browser: don't call the API from here.
 */
export default function ChartGallery() {
  return (
    <Container size="xl" py="xl">
      <Stack gap={48}>
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={1} size="h2">
              Chart playground
            </Title>
            <Text c="dimmed" maw={620}>
              Every kind of chart in Glint, on made-up data. Open one to change it, and see its settings and its data.
              Nothing here is saved or sent anywhere. For everything around the charts, see the{' '}
              <Anchor component={Link} to="/playground/design" inherit>
                design playground
              </Anchor>
              .
            </Text>
          </div>
          <ColorSchemeSwitch />
        </Group>
        {chartTypes.map(({ value, label, description }) => (
          <Stack key={value} component="section" gap="md" aria-label={label}>
            <div>
              <Title order={2} size="h3">
                {label}
              </Title>
              <Text size="sm" c="dimmed">
                {description}
              </Text>
            </div>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              {examples
                .filter(({ config }) => config.type === value)
                .map((example) => (
                  <ExampleCard key={example.id} example={example} />
                ))}
            </SimpleGrid>
          </Stack>
        ))}
      </Stack>
    </Container>
  );
}

function ExampleCard({ example: { id, name, about, config, data } }: { example: Example }) {
  const navigate = useNavigate();
  const address = `/playground/charts/${id}`;
  return (
    <Paper
      withBorder
      p="md"
      className="glint-lift glint-card"
      style={{ cursor: 'pointer' }}
      // The whole card opens it, except what does something of its own, such as sorting a table.
      onClick={(event) => {
        if (!(event.target as Element).closest('a, button')) {
          void navigate(address);
        }
      }}
    >
      <Stack gap="sm">
        <div>
          <Title order={3} size="h5">
            <Anchor component={Link} to={address} c="inherit" underline="never" inherit>
              {name}
            </Anchor>
          </Title>
          <Text size="sm" c="dimmed">
            {about}
          </Text>
        </div>
        <Box>
          <Chart config={config} data={data} height={300} />
        </Box>
      </Stack>
    </Paper>
  );
}
