import { useMemo, useState } from 'react';
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Code,
  CopyButton,
  Group,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CashbackResponse, CashbackSnapshot } from '@zm/shared';
import { api } from '../api/client';
import { ErrorAlert, PageLoader } from '../components/ui';
import { dateShort, money, monthLabel, number } from '../lib/format';

const LATEST = 'latest';
const ALL = 'all';

function rate(value: number): string {
  return `${number(value, 2)}%`;
}

function categoryKey(name: string): string {
  return name.trim().toLowerCase().replace(/ё/g, 'е');
}

export function CashbackPage() {
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState<string>(LATEST);
  const [deleteTarget, setDeleteTarget] = useState<CashbackSnapshot | null>(null);
  const cashback = useQuery({
    queryKey: ['cashback'],
    queryFn: () => api<CashbackResponse>('/api/cashback'),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/cashback/snapshots/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setDeleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['cashback'] });
      notifications.show({ message: 'Снимок удалён', color: 'brand' });
    },
    onError: (e) => notifications.show({ message: (e as Error).message, color: 'red' }),
  });

  const periods = cashback.data?.periods ?? [];
  const activePeriod =
    period === LATEST
      ? (periods[0] ?? ALL)
      : period === ALL || periods.includes(period)
        ? period
        : (periods[0] ?? ALL);

  const visible = useMemo(() => {
    const list = cashback.data?.snapshots ?? [];
    if (activePeriod === ALL) return list;
    return list.filter((s) => s.period === activePeriod);
  }, [cashback.data, activePeriod]);

  /** Best rate per category name among the visible cards (only meaningful for one month). */
  const best = useMemo(() => {
    const map = new Map<
      string,
      { name: string; percent: number; bank: string; cardName: string; note: string | null }
    >();
    for (const s of visible) {
      for (const c of s.categories) {
        const key = categoryKey(c.name);
        const prev = map.get(key);
        if (!prev || c.percent > prev.percent) {
          map.set(key, {
            name: c.name,
            percent: c.percent,
            bank: s.bank,
            cardName: s.cardName,
            note: c.note ?? s.note,
          });
        }
      }
    }
    return [...map.values()].sort((a, b) => b.percent - a.percent);
  }, [visible]);

  return (
    <Stack gap="md" maw={1100}>
      <Group justify="space-between" align="flex-end" wrap="wrap">
        <div>
          <Title order={2}>Кэшбэк по картам</Title>
          <Text size="sm" c="dimmed">
            Категории кэшбэка по картам разных банков. ИИ-агент присылает их из скриншотов
            банковских приложений через MCP.
          </Text>
        </div>
        {periods.length > 0 && (
          <Select
            w={220}
            aria-label="Месяц"
            value={activePeriod}
            onChange={(v) => setPeriod(v ?? LATEST)}
            allowDeselect={false}
            data={[
              ...(periods.length > 1 ? [{ value: ALL, label: 'Все месяцы' }] : []),
              ...periods.map((p) => ({ value: p, label: monthLabel(p) })),
            ]}
          />
        )}
      </Group>

      {cashback.isPending ? (
        <PageLoader />
      ) : cashback.isError ? (
        <ErrorAlert error={cashback.error} />
      ) : cashback.data.snapshots.length === 0 ? (
        <EmptyCashback />
      ) : (
        <>
          {activePeriod !== ALL && best.length > 0 && (
            <Card>
              <Title order={4}>Где выгоднее платить</Title>
              <Text size="sm" c="dimmed" mb="md">
                Лучшая карта по каждой категории за {monthLabel(activePeriod).toLowerCase()}.
              </Text>
              <Table.ScrollContainer minWidth={520} maxHeight={420}>
                <Table striped highlightOnHover stickyHeader>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Категория</Table.Th>
                      <Table.Th ta="right">Кэшбэк</Table.Th>
                      <Table.Th>Банк</Table.Th>
                      <Table.Th>Карта</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {best.map((b) => (
                      <Table.Tr key={categoryKey(b.name)}>
                        <Table.Td>
                          <Text size="sm">{b.name}</Text>
                          {b.note && (
                            <Text size="xs" c="dimmed">
                              {b.note}
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td ta="right" className="tabular" fw={600}>
                          {rate(b.percent)}
                        </Table.Td>
                        <Table.Td>{b.bank}</Table.Td>
                        <Table.Td>{b.cardName}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Card>
          )}

          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md" verticalSpacing="md">
            {visible.map((s) => (
              <SnapshotCard key={s.id} snapshot={s} onDelete={() => setDeleteTarget(s)} />
            ))}
          </SimpleGrid>
        </>
      )}

      <Modal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Удалить снимок категорий?"
        centered
      >
        <Text size="sm" mb="md">
          {deleteTarget
            ? `Категории карты «${deleteTarget.bank} — ${deleteTarget.cardName}» за ${monthLabel(
                deleteTarget.period,
              ).toLowerCase()} будут удалены. Их можно будет прислать заново через MCP.`
            : ''}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setDeleteTarget(null)}>
            Отмена
          </Button>
          <Button
            color="red"
            loading={remove.isPending}
            onClick={() => deleteTarget && remove.mutate(deleteTarget.id)}
          >
            Удалить
          </Button>
        </Group>
      </Modal>
    </Stack>
  );
}

function SnapshotCard({
  snapshot: s,
  onDelete,
}: {
  snapshot: CashbackSnapshot;
  onDelete: () => void;
}) {
  return (
    <Card>
      <Group justify="space-between" align="flex-start" mb="xs" wrap="nowrap">
        <div>
          <Group gap="xs" wrap="wrap">
            <Title order={5}>{s.bank}</Title>
            <Badge variant="light" size="sm">
              {monthLabel(s.period)}
            </Badge>
          </Group>
          <Text size="sm" c="dimmed">
            {s.cardName}
          </Text>
        </div>
        <Tooltip label="Удалить снимок">
          <ActionIcon variant="subtle" color="red" onClick={onDelete} aria-label="Удалить снимок">
            <IconTrash size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>

      <Table verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Категория</Table.Th>
            <Table.Th ta="right">Кэшбэк</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {s.categories.map((c) => (
            <Table.Tr key={c.id}>
              <Table.Td>
                <Text size="sm">{c.name}</Text>
                {(c.note || c.maxAmount !== null) && (
                  <Text size="xs" c="dimmed">
                    {[
                      c.note,
                      c.maxAmount !== null ? `до ${money(c.maxAmount)} кэшбэка в месяц` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                )}
              </Table.Td>
              <Table.Td ta="right" className="tabular" fw={600}>
                {rate(c.percent)}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>

      <Text size="xs" c="dimmed" mt="sm">
        {[s.source, `обновлено ${dateShort(s.updatedAt.slice(0, 10))}`].filter(Boolean).join(' · ')}
        {s.note ? ` · ${s.note}` : ''}
      </Text>
    </Card>
  );
}

function EmptyCashback() {
  const mcpUrl = `${window.location.origin}/mcp`;
  return (
    <Card>
      <Title order={4}>Категорий пока нет</Title>
      <Text size="sm" c="dimmed" mb="md">
        Раз в месяц пришлите ИИ-агенту скриншоты категорий кэшбэка из банковских приложений — он
        разберёт их и сохранит сюда через MCP. Токен для доступа создаётся в настройках.
      </Text>
      <Stack gap="xs">
        <Text size="sm" fw={500}>
          Адрес MCP-сервера
        </Text>
        <Group gap="xs" wrap="nowrap">
          <Code block style={{ flex: 1 }}>
            {mcpUrl}
          </Code>
          <CopyButton value={mcpUrl}>
            {({ copied, copy }) => (
              <Tooltip label={copied ? 'Скопировано' : 'Скопировать'}>
                <ActionIcon variant="light" onClick={copy} aria-label="Скопировать адрес">
                  {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                </ActionIcon>
              </Tooltip>
            )}
          </CopyButton>
        </Group>
        <Text size="sm" fw={500} mt="xs">
          Что попросить у агента
        </Text>
        <Code block>
          Разбери скриншоты категорий кэшбэка и сохрани их через MCP-инструмент save_cashback: банк,
          карта, месяц и все категории с процентами.
        </Code>
        <Text size="xs" c="dimmed">
          Агенту понадобятся адрес выше и токен из раздела «Настройки → Доступ по MCP» (заголовок
          Authorization: Bearer …).
        </Text>
      </Stack>
    </Card>
  );
}
