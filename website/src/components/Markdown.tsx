import { Anchor, Blockquote, Box, Checkbox, Code, Divider, List, Table, Text, Title } from '@mantine/core';
import { createContext, isValidElement, memo, use, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';

/** Whether what's drawn is inside a link, where another link can't be. */
const InLink = createContext(false);

/**
 * A link in Glint opens in the same tab, through the router, so the page can
 * ask about unsaved changes. Others open in a new one. Only web and email
 * addresses are links: anything else is only its text.
 */
function MarkdownLink({ href, children }: { href: string | undefined; children: ReactNode }) {
  const inLink = use(InLink);
  const to = inLink ? null : destination(href);
  if (!to) {
    return children;
  }
  const inside = <InLink value={true}>{children}</InLink>;
  if (to.kind === 'glint') {
    return (
      <Anchor component={Link} to={to.path} inherit>
        {inside}
      </Anchor>
    );
  }
  return (
    <Anchor
      href={to.href}
      inherit
      rel="noopener noreferrer"
      // An email link opens the mail app, so a new tab would stay empty.
      target={to.kind === 'web' ? '_blank' : undefined}
    >
      {inside}
    </Anchor>
  );
}

type Destination = { kind: 'glint'; path: string } | { kind: 'web' | 'email'; href: string };

function destination(href: string | undefined): Destination | null {
  // An address with no site, such as "page" or "#place", has nowhere to go from a dashboard.
  if (!href || !/^(\/|https?:|mailto:)/i.test(href)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return null;
  }
  if (url.protocol === 'mailto:') {
    return { kind: 'email', href: url.href };
  }
  return url.origin === window.location.origin
    ? { kind: 'glint', path: url.pathname + url.search + url.hash }
    : { kind: 'web', href: url.href };
}

/** Headings go one step down, so that none outranks the name of what the text is on. */
const heading = (order: 3 | 4 | 5 | 6, size: 'h2' | 'h3' | 'h4') =>
  function Heading({ children }: { children?: ReactNode }) {
    return (
      <Title order={order} size={size}>
        {children}
      </Title>
    );
  };

// Each piece of Markdown as one of Mantine's components, so its look comes from the theme.
const components: Components = {
  h1: heading(3, 'h2'),
  h2: heading(4, 'h3'),
  h3: heading(5, 'h4'),
  h4: heading(6, 'h4'),
  h5: heading(6, 'h4'),
  h6: heading(6, 'h4'),
  p: ({ children }) => <Text>{children}</Text>,
  a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  // Never loaded: that would call another server from every viewer's browser.
  img: ({ src, alt }) => {
    const address = typeof src === 'string' ? src : undefined;
    return <MarkdownLink href={address}>{alt || address || 'Image'}</MarkdownLink>;
  },
  ul: ({ children }) => <List>{children}</List>,
  ol: ({ start, children }) => (
    <List type="ordered" {...{ start }}>
      {children}
    </List>
  ),
  li: ({ className, children }) => (
    <List.Item className={className?.includes('task-list-item') ? 'glint-markdown-task' : undefined}>{children}</List.Item>
  ),
  input: ({ checked }) => (
    <Checkbox.Indicator
      component="span"
      size="xs"
      checked={!!checked}
      role="img"
      aria-label={checked ? 'Done' : 'Not done'}
    />
  ),
  code: ({ children }) => <Code fz="0.875em">{children}</Code>,
  pre: ({ children }) => (
    <Code block fz="sm">
      {/* Its own code element would be drawn as inline code. */}
      {isValidElement<{ children?: ReactNode }>(children) ? children.props.children : children}
    </Code>
  ),
  blockquote: ({ children }) => (
    <Blockquote color="gray" px="md" py="xs">
      {children}
    </Blockquote>
  ),
  hr: () => <Divider />,
  // A wide table scrolls by itself, without moving the text around it.
  table: ({ children }) => (
    <Box style={{ overflowX: 'auto' }}>
      <Table w="auto">{children}</Table>
    </Box>
  ),
  thead: ({ children }) => <Table.Thead>{children}</Table.Thead>,
  tbody: ({ children }) => <Table.Tbody>{children}</Table.Tbody>,
  tr: ({ children }) => <Table.Tr>{children}</Table.Tr>,
  th: ({ style, children }) => <Table.Th style={style}>{children}</Table.Th>,
  td: ({ style, children }) => <Table.Td style={style}>{children}</Table.Td>,
};

/** As a document's text has it: each table as wide as the text, framed, with its header shaded, as design/table.css draws it. */
const fullWidthComponents: Components = {
  ...components,
  table: ({ children }) => (
    <Box className="glint-table-scroll">
      <Table w="100%" className="glint-table" withRowBorders={false}>
        {children}
      </Table>
    </Box>
  ),
};

const plugins = [remarkGfm];

/** What a caption or a table cell may hold: a line, with bold, italic, strikethrough, code, and links. */
const inlineElements = ['p', 'strong', 'em', 'del', 'code', 'a'];

const inlineComponents: Components = {
  ...components,
  // Its size and color come from around it, such as a caption's smaller, dimmed text.
  p: ({ children }) => (
    <Text inherit component="span" display="block">
      {children}
    </Text>
  ),
};

/**
 * Markdown in Glint's own type. It makes React elements, never HTML strings:
 * HTML in the text shows as it was typed, and nothing is loaded from elsewhere.
 * Inline, as for a caption, it keeps only bold, italic, strikethrough, code,
 * and links.
 * Tables are as wide as their columns, or with fullWidthTables, as wide as
 * the text. It's a fair amount of code, so import it lazily.
 */
const Markdown = memo(function Markdown({
  text,
  inline = false,
  fullWidthTables = false,
}: {
  text: string;
  inline?: boolean;
  fullWidthTables?: boolean;
}) {
  if (inline) {
    // Anything else, such as a heading or a list, shows only its text.
    return (
      <ReactMarkdown
        remarkPlugins={plugins}
        components={inlineComponents}
        allowedElements={inlineElements}
        unwrapDisallowed
      >
        {text}
      </ReactMarkdown>
    );
  }
  return (
    <div className="glint-markdown">
      <ReactMarkdown remarkPlugins={plugins} components={fullWidthTables ? fullWidthComponents : components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
export default Markdown;
