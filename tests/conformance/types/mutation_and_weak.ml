let counter = ref 0
let next () = incr counter; !counter
let cell = ref []
let () = cell := [1.5]
let table = Hashtbl.create 16
let () = Hashtbl.replace table "k" [true]
let fresh_ref () = ref []
let reversed = List.rev []
let boxed = (fun x -> x) None
let weak_fn = List.map (fun x -> x)
let both = (List.rev [], ref [])
let arr = [| 1; 2 |]
let matrix = Array.make_matrix 2 2 0.
let swap_cells a i j = let t = a.(i) in a.(i) <- a.(j); a.(j) <- t
let memo f =
  let cache = Hashtbl.create 8 in
  fun x -> match Hashtbl.find_opt cache x with
    | Some y -> y
    | None -> let y = f x in Hashtbl.add cache x y; y
let queue = Queue.create ()
let () = Queue.push 'c' queue
let buffer = Buffer.create 8
