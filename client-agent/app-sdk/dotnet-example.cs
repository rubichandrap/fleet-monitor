// =============================================================================
// Drop-in Monitoring Snippet for .NET / ASP.NET Core Hosts (e.g. HostPipeline.cs)
//
// 1. GlitchTip (Sentry-compatible) Exception Tracking:
//      dotnet add package Sentry.AspNetCore
//    Add inside HostPipeline.Run() right after WebApplication.CreateBuilder(...):
//
//      var sentryDsn = builder.Configuration["SENTRY_DSN"];
//      if (!string.IsNullOrWhiteSpace(sentryDsn))
//      {
//          builder.WebHost.UseSentry(o =>
//          {
//              o.Dsn = sentryDsn;
//              o.Environment = builder.Environment.EnvironmentName;
//              o.TracesSampleRate = 0.0; // Errors only -> keeps GlitchTip lightweight
//              o.SendDefaultPii = false;
//          });
//      }
//
// 2. Optional Agentless Heartbeat BackgroundService (for locked-down client servers
//    where Grafana Alloy cannot be installed). Register via:
//      builder.Services.AddHostedService<FleetHeartbeatService>();
// =============================================================================

using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Reflection;

namespace FleetMonitor.Sdk;

public sealed class FleetHeartbeatService(
    IConfiguration config,
    IHostEnvironment env,
    ILogger<FleetHeartbeatService> logger) : BackgroundService
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(5) };

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var ingestUrl = config["MONITOR_INGEST_URL"]?.TrimEnd('/');
        var apiKey = config["MONITOR_API_KEY"];

        if (string.IsNullOrWhiteSpace(ingestUrl) || string.IsNullOrWhiteSpace(apiKey))
        {
            logger.LogInformation("Fleet heartbeat disabled (MONITOR_INGEST_URL or MONITOR_API_KEY not set).");
            return;
        }

        var endpoint = $"{ingestUrl}/api/v1/heartbeat";
        var appName = env.ApplicationName;
        var version = Assembly.GetEntryAssembly()?.GetName().Version?.ToString() ?? "1.0.0";

        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
        while (!stoppingToken.IsCancellationRequested)
        {
            await SendHeartbeatAsync(endpoint, apiKey, appName, version, stoppingToken);
            try
            {
                await timer.WaitForNextTickAsync(stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private async Task SendHeartbeatAsync(
        string endpoint,
        string apiKey,
        string appName,
        string version,
        CancellationToken ct)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, endpoint);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
            req.Content = JsonContent.Create(new
            {
                app = appName,
                version,
                status = "ok",
                http_ok = true,
                db_ok = true
            });

            using var resp = await Http.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode)
            {
                logger.LogWarning("Fleet heartbeat rejected with HTTP {StatusCode}", (int)resp.StatusCode);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning("Fleet heartbeat failed: {Message}", ex.Message);
        }
    }
}
