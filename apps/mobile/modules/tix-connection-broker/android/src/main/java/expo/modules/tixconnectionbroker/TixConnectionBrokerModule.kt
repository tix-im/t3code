package expo.modules.tixconnectionbroker

import android.app.PendingIntent
import android.os.RemoteException
import java.io.IOException
import android.os.Handler
import android.os.Looper
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import okhttp3.Call
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.RequestBody.Companion.toRequestBody
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.tixim.broker.BrokerClient
import org.tixim.broker.EndpointHttpClient
import org.tixim.broker.IBrokerCallback
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** Generic React Native adapter: selection, assertions and bounded HTTP/WebSocket IO. */
class TixConnectionBrokerModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val workers = Executors.newFixedThreadPool(8)
  private val ids = AtomicLong(1)

  @Volatile private var broker: BrokerClient? = null
  private var binding = false
  private var selection: Promise? = null
  private val selecting get() = selection != null

  @Volatile private var background = false
  private val waiting = mutableListOf<Pair<() -> Unit, (String) -> Unit>>()
  private val clients = ConcurrentHashMap<String, EndpointHttpClient>()
  private data class Http(
    val grant: String,
    @Volatile var call: Call? = null,
    @Volatile var response: Response? = null
  )
  private data class Socket(
    val grant: String,
    val acknowledged: Semaphore = Semaphore(0),
    @Volatile var socket: WebSocket? = null
  )
  private val requests = ConcurrentHashMap<Long, Http>()
  private val sockets = ConcurrentHashMap<Long, Socket>()

  private fun connected(success: () -> Unit, failure: (String) -> Unit) {
    main.post {
      waiting.add(success to failure)
      connectWaiting()
    }
  }
  private fun connectWaiting() {
    if (background || binding || waiting.isEmpty()) return
    if (broker != null) {
      val callbacks = waiting.toList()
      waiting.clear()
      callbacks.forEach { it.first() }
      return
    }
    binding = true
    val context = appContext.reactContext
    if (context == null) {
      failBinding("brokerUnavailable")
    } else {
      val next = BrokerClient(context.applicationContext)
      broker = next
      next.bind({
        binding = false
        if (background && !selecting) suspendConnections() else connectWaiting()
      }, { code -> failBinding(code) })
    }
  }

  private fun failBinding(code: String) {
    binding = false
    broker?.close()
    broker = null
    selection?.reject(code, "Tix disconnected. Choose Connect through Tix again.", null)
    selection = null
    val callbacks = waiting.toList()
    waiting.clear()
    callbacks.forEach { it.second(code) }
    releaseAll()
    sendEvent("state", mapOf("state" to code))
  }
  private fun brokerOperation(onFailure: (Exception) -> Unit, operation: () -> Unit) {
    try {
      operation()
    } catch (error: IOException) {
      onFailure(error)
    } catch (error: RemoteException) {
      onFailure(error)
    } catch (error: PendingIntent.CanceledException) {
      onFailure(error)
    } catch (error: SecurityException) {
      onFailure(error)
    } catch (error: IllegalArgumentException) {
      onFailure(error)
    } catch (error: IllegalStateException) {
      onFailure(error)
    }
  }
  private fun async(promise: Promise, operation: () -> Any?) {
    workers.execute {
      brokerOperation({ error -> promise.reject("brokerOperationFailed", error.message, error) }) {
        promise.resolve(operation())
      }
    }
  }
  private fun client(grant: String): EndpointHttpClient = clients.computeIfAbsent(grant) {
    val connection = broker ?: error("Tix is disconnected")
    connection.observe(
      grant,
      object : IBrokerCallback.Stub() {
        override fun onSelected(grantId: String) = Unit
        override fun onFailure(code: String) {
          sendEvent(
            "state",
            mapOf(
              "grant" to grant,
              "state" to code
            )
          )
        }
        override fun onStateChanged(grantId: String, state: String) {
          sendEvent("state", mapOf("grant" to grantId, "state" to state))
        }
      }
    )
    EndpointHttpClient(connection, grant)
  }
  private fun request(path: String, headers: Map<String, String>): Request.Builder {
    require(path.startsWith("/") && !path.startsWith("//") && !path.contains('\\'))
    val request = Request.Builder().url(EndpointHttpClient.ORIGIN + path)
    headers.forEach { (key, value) -> request.addHeader(key, value) }
    return request
  }
  private fun cancelHttp(id: Long) {
    requests.remove(id)?.let {
      it.call?.cancel()
      it.response?.close()
    }
  }
  private fun release(grant: String) {
    requests.entries.filter { it.value.grant == grant }.forEach { cancelHttp(it.key) }
    sockets.entries.filter { it.value.grant == grant }.forEach { (id, state) ->
      sockets.remove(id)
      state.socket?.cancel()
      state.acknowledged.release()
    }
    clients.remove(grant)?.close()
  }
  private fun releaseAll() {
    requests.keys.toList().forEach(::cancelHttp)
    clients.keys.toList().forEach(::release)
  }
  private fun suspendConnections() {
    releaseAll()
    broker?.close()
    broker = null
    binding = false
  }

  override fun definition() = ModuleDefinition {
    Name("TixConnectionBroker")
    Events("handoff", "state", "socketOpen", "socketMessage", "socketError", "socketClose")

    handoffFunctions()
    grantFunctions()
    httpFunctions()
    socketFunctions()
    lifecycleCallbacks()
  }

  private fun ModuleDefinitionBuilder.handoffFunctions() {
    Function("takeHandoff") {
      val intent = appContext.currentActivity?.intent
      val reference = intent?.getStringExtra("org.tixim.broker.HANDOFF")
      intent?.removeExtra("org.tixim.broker.HANDOFF")
      reference
    }
    OnNewIntent { intent ->
      intent.getStringExtra("org.tixim.broker.HANDOFF")?.let { reference ->
        appContext.currentActivity?.intent = intent
        sendEvent("handoff", mapOf("reference" to reference))
      }
    }
    AsyncFunction("consumeHandoff") { reference: String, promise: Promise ->
      connected({
        async(promise) { broker!!.consumeHandoff(reference) }
      }, { promise.reject(it, "Reconnect through Tix", null) })
    }
  }

  private fun ModuleDefinitionBuilder.grantFunctions() {
    AsyncFunction("selectEndpoint") { application: String, access: String, promise: Promise ->
      connected({
        if (selecting) {
          promise.reject("selectionPending", "A Tix picker is already open", null)
          return@connected
        }
        selection = promise
        val callback = object : IBrokerCallback.Stub() {
          override fun onSelected(grant: String) {
            main.post {
              if (selection !== promise) return@post
              selection = null
              if (background) suspendConnections()
              promise.resolve(grant)
            }
          }
          override fun onFailure(code: String) {
            main.post {
              if (selection !== promise) return@post
              selection = null
              if (background) suspendConnections()
              promise.reject(code, "Tix selection did not complete: $code", null)
            }
          }
          override fun onStateChanged(grant: String, state: String) {
            sendEvent("state", mapOf("grant" to grant, "state" to state))
          }
        }
        brokerOperation({ error ->
          selection = null
          promise.reject("brokerUnavailable", error.message, error)
        }) {
          broker!!.selectEndpoint(application, access, callback).send()
        }
      }, { promise.reject(it, "Install or update Tix, then try again", null) })
    }
    AsyncFunction("bootstrap") { grant: String, promise: Promise ->
      connected({
        async(promise) { broker!!.bootstrap(grant) }
      }, { promise.reject(it, "Reconnect through Tix", null) })
    }
    AsyncFunction("revoke") { grant: String, promise: Promise ->
      connected({
        async(promise) {
          release(grant)
          broker!!.revoke(grant)
          null
        }
      }, { promise.reject(it, "Open Tix to revoke this grant", null) })
    }
    Function("release") { grant: String -> release(grant) }
  }

  private fun ModuleDefinitionBuilder.httpFunctions() {
    Function("httpReserve") { grant: String ->
      check(requests.size < 32) { "Too many application requests" }
      val id = ids.getAndIncrement()
      requests[id] = Http(grant)
      id
    }
    AsyncFunction("httpOpen") {
        id: Long,
        path: String,
        method: String,
        headers: Map<String, String>,
        body: String?,
        promise: Promise
      ->
      connected({
        async(promise) {
          val state = requests[id] ?: error("Request was cancelled")
          val bytes = body?.let { Base64.decode(it, Base64.NO_WRAP) }
          require(bytes == null || bytes.size <= 8 * 1024 * 1024) { "Request body is too large" }
          val request = request(path, headers).method(method, bytes?.toRequestBody()).build()
          val call = client(state.grant).newCall(request)
          state.call = call
          var opened = false
          try {
            check(requests[id] === state) { "Request was cancelled" }
            val response = call.execute()
            state.response = response
            check(requests[id] === state) { "Request was cancelled" }
            opened = true
            mapOf("id" to id, "status" to response.code, "headers" to response.headers.toMultimap())
          } finally {
            if (!opened) {
              call.cancel()
              state.response?.close()
              cancelHttp(id)
            }
          }
        }
      }, {
        cancelHttp(id)
        promise.reject(it, "Reconnect through Tix", null)
      })
    }
    AsyncFunction("httpRead") { id: Long, promise: Promise ->
      async(promise) {
        val state = requests[id] ?: error("Request was closed")
        synchronized(state) {
          val source = state.response?.body?.source() ?: error("Response has no body")
          val buffer = okio.Buffer()
          val count = source.read(buffer, 32 * 1024)
          if (count == -1L) {
            cancelHttp(id)
            null
          } else {
            Base64.encodeToString(buffer.readByteArray(), Base64.NO_WRAP)
          }
        }
      }
    }
    Function("httpCancel") { id: Long -> cancelHttp(id) }
  }

  private fun ModuleDefinitionBuilder.socketFunctions() {
    Function("socketConnect") { grant: String, path: String, protocols: List<String> ->
      check(!background) { "Return to T3 to reconnect" }
      check(sockets.size < 16) { "Too many application sockets" }
      val id = ids.getAndIncrement()
      val state = Socket(grant)
      sockets[id] = state
      val request = request(path, emptyMap())
      if (protocols.isNotEmpty()) {
        request.header(
          "Sec-WebSocket-Protocol",
          protocols.joinToString(",")
        )
      }
      val listener = object : WebSocketListener() {
        override fun onOpen(socket: WebSocket, response: Response) {
          sendEvent("socketOpen", mapOf("id" to id))
        }
        private fun message(text: String?, binary: ByteString?) {
          val size = binary?.size ?: text!!.toByteArray().size
          if (size > 8 * 1024 * 1024) {
            state.socket?.cancel()
            return
          }
          sendEvent("socketMessage", mapOf("id" to id, "text" to text, "data" to binary?.base64()))
          // One outstanding message per socket bounds native-to-JS buffering.
          if (!state.acknowledged.tryAcquire(30, TimeUnit.SECONDS)) state.socket?.cancel()
        }
        override fun onMessage(socket: WebSocket, text: String) = message(text, null)
        override fun onMessage(socket: WebSocket, bytes: ByteString) = message(null, bytes)
        override fun onClosing(
          socket: WebSocket,
          code: Int,
          reason: String
        ) {
          socket.close(code, reason)
        }
        override fun onClosed(socket: WebSocket, code: Int, reason: String) {
          sockets.remove(id)
          sendEvent(
            "socketClose",
            mapOf(
              "id" to id,
              "code" to code,
              "reason" to reason,
              "wasClean" to true
            )
          )
        }
        override fun onFailure(socket: WebSocket, error: Throwable, response: Response?) {
          sockets.remove(id)
          sendEvent(
            "socketError",
            mapOf(
              "id" to id,
              "message" to (error.message ?: "Tix connection closed")
            )
          )
          sendEvent(
            "socketClose",
            mapOf(
              "id" to id,
              "code" to 1006,
              "reason" to "Tix connection closed",
              "wasClean" to false
            )
          )
        }
      }
      try {
        state.socket = client(grant).newWebSocket(request.build(), listener)
      } finally {
        if (state.socket == null) sockets.remove(id)
      }
      id
    }
    Function("socketAcknowledge") { id: Long -> sockets[id]?.acknowledged?.release() }
    Function("socketSend") { id: Long, text: String?, data: String? ->
      val socket = sockets[id]?.socket ?: error("Socket is closed")
      check(socket.queueSize() < 1024 * 1024) { "Socket is backpressured" }
      val accepted = if (text != null) {
        socket.send(text)
      } else {
        socket.send(Base64.decode(data ?: error("Missing frame"), Base64.NO_WRAP).toByteString())
      }
      check(accepted) { "Socket is closed or backpressured" }
    }
    Function("socketClose") { id: Long, code: Int, reason: String ->
      sockets[id]?.let {
        it.acknowledged.release()
        it.socket?.close(code, reason)
      }
    }
  }

  private fun ModuleDefinitionBuilder.lifecycleCallbacks() {
    OnActivityEntersBackground {
      main.post {
        background = true
        if (!selecting) suspendConnections()
      }
    }
    OnActivityEntersForeground {
      main.post {
        background = false
        connectWaiting()
      }
    }
    OnDestroy {
      main.post {
        suspendConnections()
        val callbacks = waiting.toList()
        waiting.clear()
        callbacks.forEach { it.second("brokerDisconnected") }
        selection?.reject("brokerDisconnected", "T3 closed the connection request", null)
        selection = null
        workers.shutdownNow()
      }
    }
  }
}
