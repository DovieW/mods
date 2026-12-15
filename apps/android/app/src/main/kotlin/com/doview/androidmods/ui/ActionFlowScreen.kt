package com.doview.androidmods.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.doview.androidmods.actions.ActionResolverConnection
import com.doview.androidmods.actions.FlowRequest
import com.doview.androidmods.actions.FlowRequestKind
import com.doview.androidmods.actions.previewFlowRequest
import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.ActionResolverProvider
import com.doview.androidmods.core.ActionResolverTier
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.core.InstantActionsSettings
import com.doview.androidmods.mods
import com.doview.androidmods.settings.ProviderConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.min
import kotlin.math.roundToInt

internal const val ACTION_FLOW_ROUTE = "instant-action-flow"
internal const val FLOW_ACTIONS_ROUTE = "flow-actions"
internal const val FLOW_HISTORY_ROUTE = "flow-history"
internal const val FLOW_MODELS_ROUTE = "flow-models"

@Composable
internal fun ActionFlowScreen(settings: InstantActionsSettings, navigate: (String?) -> Unit) {
    var listView by rememberSaveable { mutableStateOf(false) }
    var selected by rememberSaveable { mutableStateOf<ActionFlowStep?>(null) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            FilterChip(!listView, { listView = false }, { Text("Map") })
            FilterChip(listView, { listView = true }, { Text("Steps") })
        }
        Row(Modifier.padding(horizontal = 12.dp)) {
            TextButton(onClick = { navigate(FLOW_ACTIONS_ROUTE) }) { Text("Actions") }
            TextButton(onClick = { navigate(FLOW_MODELS_ROUTE) }) { Text("Models") }
            TextButton(onClick = { navigate(FLOW_HISTORY_ROUTE) }) { Text("History") }
        }
        HorizontalDivider()
        if (listView) {
            LazyColumn(Modifier.fillMaxSize()) {
                items(ActionFlowStep.entries, key = { it.name }) { step ->
                    LinkRow(step.title) { selected = step }
                }
            }
        } else ActionFlowMap { selected = it }
    }
    selected?.let { step -> FlowStepDialog(step, settings, navigate) { selected = null } }
}

private val flowCardWidth = 164.dp
private val flowCardHeight = 58.dp
private val flowStrideX = 198.dp
private val flowStrideY = 92.dp
private val flowMargin = 16.dp
private val flowWidth = flowMargin * 2 + flowStrideX * 4 + flowCardWidth
private val flowHeight = flowMargin * 2 + flowStrideY * 7 + flowCardHeight

@Composable
private fun ActionFlowMap(select: (ActionFlowStep) -> Unit) {
    var zoom by rememberSaveable { mutableFloatStateOf(1f) }
    var panX by rememberSaveable { mutableFloatStateOf(Float.NaN) }
    var panY by rememberSaveable { mutableFloatStateOf(0f) }
    Column(Modifier.fillMaxSize()) {
        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f).clipToBounds()) {
            val density = LocalDensity.current
            val width = constraints.maxWidth.toFloat().coerceAtLeast(1f)
            val height = constraints.maxHeight.toFloat().coerceAtLeast(1f)
            val graphWidth = with(density) { flowWidth.toPx() }
            val graphHeight = with(density) { flowHeight.toPx() }
            val fit = min(width / graphWidth, height / graphHeight).coerceAtMost(1f)
            fun origin(pan: Float, view: Float, graph: Float): Float =
                if (graph <= view || pan.isNaN()) (view - graph) / 2 else pan.coerceIn(view - graph, 0f)
            fun move(next: Float, anchor: Offset, pan: Offset = Offset.Zero) {
                val scale = next.coerceIn(fit, 2.5f)
                val ratio = scale / zoom
                panX = origin(anchor.x - (anchor.x - origin(panX, width, graphWidth * zoom)) * ratio + pan.x,
                    width, graphWidth * scale)
                panY = origin(anchor.y - (anchor.y - origin(panY, height, graphHeight * zoom)) * ratio + pan.y,
                    height, graphHeight * scale)
                zoom = scale
            }
            val onTransform by rememberUpdatedState({ anchor: Offset, pan: Offset, change: Float -> move(zoom * change, anchor, pan) })
            val edgeColor = MaterialTheme.colorScheme.outlineVariant
            val focusColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.65f)
            val center = Offset(width / 2, height / 2)
            Box(Modifier.fillMaxSize().pointerInput(Unit) {
                detectTransformGestures { centroid, pan, change, _ -> onTransform(centroid, pan, change) }
            }) {
                Box(Modifier.wrapContentSize(Alignment.TopStart, unbounded = true).size(flowWidth, flowHeight).graphicsLayer {
                    transformOrigin = TransformOrigin(0f, 0f)
                    scaleX = zoom
                    scaleY = zoom
                    translationX = origin(panX, width, graphWidth * zoom)
                    translationY = origin(panY, height, graphHeight * zoom)
                }) {
                    Canvas(Modifier.fillMaxSize()) {
                        val w = flowCardWidth.toPx()
                        val h = flowCardHeight.toPx()
                        fun centerOf(step: ActionFlowStep) = Offset((flowMargin + flowStrideX * step.column).toPx() + w / 2,
                            (flowMargin + flowStrideY * step.row).toPx() + h / 2)
                        for ((from, to) in actionFlowConnections) {
                            val a = centerOf(from)
                            val b = centerOf(to)
                            val color = if (from.column == 2 && to.column == 2) focusColor else edgeColor
                            val horizontal = from.row == to.row
                            val direction = if (horizontal && b.x < a.x || !horizontal && b.y < a.y) -1f else 1f
                            val start = if (horizontal) a + Offset(direction * w / 2, 0f) else a + Offset(0f, direction * h / 2)
                            val end = if (horizontal) b - Offset(direction * w / 2, 0f) else b - Offset(0f, direction * h / 2)
                            val lane = start.y + direction * 16.dp.toPx()
                            drawPath(Path().apply {
                                moveTo(start.x, start.y)
                                if (!horizontal && a.x != b.x) { lineTo(start.x, lane); lineTo(end.x, lane) }
                                lineTo(end.x, end.y)
                            }, color, style = Stroke(width = 2.dp.toPx()))
                            val arrow = 5.dp.toPx()
                            val left = if (horizontal) Offset(-direction * arrow, -arrow) else Offset(-arrow, -direction * arrow)
                            val right = if (horizontal) Offset(-direction * arrow, arrow) else Offset(arrow, -direction * arrow)
                            drawLine(color, end, end + left, 2.dp.toPx())
                            drawLine(color, end, end + right, 2.dp.toPx())
                        }
                    }
                    for (step in ActionFlowStep.entries) {
                        Card(onClick = { select(step) }, Modifier
                            .offset(flowMargin + flowStrideX * step.column, flowMargin + flowStrideY * step.row)
                            .size(flowCardWidth, flowCardHeight),
                            colors = CardDefaults.cardColors(containerColor = if (step.request != null)
                                MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh)) {
                            Box(Modifier.fillMaxSize().padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                                Text(step.title, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center)
                            }
                        }
                    }
                }
            }
            Row(Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
                androidx.compose.material3.Surface(shape = MaterialTheme.shapes.large,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh, tonalElevation = 3.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        TextButton(onClick = { move(zoom / 1.35f, center) },
                            modifier = Modifier.semantics { contentDescription = "Zoom out" }) { Text("−") }
                        TextButton(onClick = { move(fit, center) }) { Text("Fit") }
                        Text("${(zoom * 100).roundToInt()}%", style = MaterialTheme.typography.labelMedium)
                        TextButton(onClick = { move(zoom * 1.35f, center) },
                            modifier = Modifier.semantics { contentDescription = "Zoom in" }) { Text("+") }
                    }
                }
            }
        }
    }
}

@Composable
private fun FlowStepDialog(
    step: ActionFlowStep,
    settings: InstantActionsSettings,
    navigate: (String?) -> Unit,
    close: () -> Unit,
) {
    val store = LocalContext.current.mods.settings
    val minimumActions = if (step.request == FlowRequestKind.ACTION) 2 else 1
    val groups = ActionDomain.entries.filter { domain ->
        InstantAction.entries.count { it.domain == domain && it.hasDirectIntegration && it.id !in settings.disabledActions } >= minimumActions
    }
    var groupId by rememberSaveable(step.name) { mutableStateOf(ActionDomain.ASSISTANT.id) }
    val group = groups.firstOrNull { it.id == groupId } ?: groups.firstOrNull() ?: ActionDomain.ASSISTANT
    var inspecting by rememberSaveable(step.name) { mutableStateOf(false) }
    val request by produceState<Result<FlowRequest?>?>(null, step, group, settings, inspecting) {
        val kind = step.request ?: return@produceState
        if (inspecting) value = withContext(Dispatchers.IO) {
            runCatching {
                val connection = store.readActionResolver(settings.resolver)?.let { it.copy(provider = it.provider.copy(token = "")) }
                    ?: exampleResolver(settings)
                previewFlowRequest(kind, settings, group, connection)
            }
        }
    }
    if (inspecting) {
        val preview = request?.getOrNull()
        if (preview != null) {
            ActionRequestDialog(preview.body, "On-device preview using an example transcript and your routing settings.\nPOST ${preview.url}") {
                inspecting = false
            }
        } else {
            AlertDialog(onDismissRequest = { inspecting = false }, title = { Text("Request JSON") }, text = {
                if (request == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                else Text(when {
                    request?.isFailure == true -> "Could not build the preview."
                    step.request == FlowRequestKind.ACTION -> "This step needs two enabled actions in the same destination."
                    else -> "Enable an action in this group to preview its request."
                })
            }, confirmButton = { TextButton(onClick = { inspecting = false }) { Text("Close") } })
        }
        return
    }
    AlertDialog(onDismissRequest = close, title = { Text(step.title) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(step.explanation)
            val next = actionFlowConnections.filter { it.first == step }.map { it.second.title }
            if (next.isNotEmpty()) {
                Text("Possible next steps", style = MaterialTheme.typography.titleSmall)
                Text(next.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
            }
            if (step.request in setOf(FlowRequestKind.ACTION, FlowRequestKind.DETAILS, FlowRequestKind.REPLY_DETAILS) && groups.isNotEmpty()) {
                Text("Example destination", style = MaterialTheme.typography.labelLarge)
                ActionEvalMenu(group.title, groups.associate { it.id to it.title }) { groupId = it }
            }
            if (step.request != null) TextButton(onClick = { inspecting = true }) { Text("Preview request JSON") }
            if (step in setOf(ActionFlowStep.ACTION, ActionFlowStep.DESTINATION, ActionFlowStep.RUN)) {
                TextButton(onClick = { navigate(FLOW_ACTIONS_ROUTE) }) { Text("Open Actions") }
            }
            if (step.request != null) TextButton(onClick = { navigate(FLOW_HISTORY_ROUTE) }) { Text("Open run history") }
        }
    }, confirmButton = { TextButton(onClick = close) { Text("Close") } })
}

private fun exampleResolver(settings: InstantActionsSettings): ActionResolverConnection {
    val resolver = settings.resolver
    val endpoint = when (resolver.provider) {
        ActionResolverProvider.OPENAI -> ProviderConfig.OPENAI_ENDPOINT
        ActionResolverProvider.GROQ -> ProviderConfig.GROQ_ENDPOINT
        else -> "https://example.invalid/v1"
    }
    val chat = resolver.provider in setOf(ActionResolverProvider.GROQ, ActionResolverProvider.CONFIGURED)
    return ActionResolverConnection(ProviderConfig(endpoint, resolver.model, ""),
        if (chat) ActionResolverTier.PROJECT else resolver.tier, chatCompletions = chat)
}
