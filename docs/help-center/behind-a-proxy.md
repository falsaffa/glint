# Behind a proxy

Admins can see who did what in **Settings › Audit log**, with the IP address it came from. If Glint is behind a proxy or load balancer, set `GLINT_TRUSTED_PROXIES` to its addresses or ranges, separated by commas, such as `10.0.0.0/8`. Glint then takes the address from the proxy's `X-Forwarded-For`. Without it, every entry has the proxy's own address.
